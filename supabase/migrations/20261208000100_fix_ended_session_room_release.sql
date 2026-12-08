-- =====================================================================
-- Fix: after "End Therapy" the room (and primary therapist) stayed blocked.
-- end_therapy only set actual_end_min, but the overlap guards still used
-- block_end_min (end_min + cleaning buffer) and end_min.
-- From now on an ended session occupies [start_min, actual_end_min) only,
-- with 0 cleaning buffer. end_min is left as booked (billing / history).
-- Cancelled / no-show rows were never blocking (all guards need 'confirmed').
-- Safe to re-run.
-- =====================================================================
begin;

create or replace function private.bookings_set_block()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if new.actual_end_min is not null then
    new.block_end_min := greatest(new.start_min + 1, least(new.actual_end_min, new.end_min));
    return new;
  end if;
  select new.end_min + t.buffer_mins into new.block_end_min
    from public.tenants t where t.id = new.tenant_id;
  if new.block_end_min is null then raise exception 'Unknown tenant for booking'; end if;
  return new;
end $$;

drop trigger if exists bookings_set_block on public.bookings;
create trigger bookings_set_block
  before insert or update of start_min, end_min, tenant_id, actual_end_min on public.bookings
  for each row execute function private.bookings_set_block();

-- release rooms for sessions that were already ended (ranges only shrink, so no conflicts)
update public.bookings set actual_end_min = actual_end_min where actual_end_min is not null;

alter table public.bookings drop constraint if exists bookings_therapist_no_overlap;
alter table public.bookings add constraint bookings_therapist_no_overlap
  exclude using gist (
    therapist_id with =, date with =,
    int4range(start_min, greatest(start_min + 1, least(coalesce(actual_end_min, end_min), end_min))) with &&
  ) where (therapist_id is not null and status = 'confirmed' and kind = 'booking');

-- A session ended after midnight must count minutes past 24:00, not restart at 0.
create or replace function public.end_therapy(p_booking_id uuid)
returns text language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  b public.bookings%rowtype; v_tz text; v_loc timestamp; v_cur_min int;
begin
  if auth.uid() is null then return 'forbidden'; end if;
  select * into b from public.bookings where id = p_booking_id and kind = 'booking' for update;
  if not found then return 'not_found'; end if;
  if not private.staff_ok(b.tenant_id, b.branch_id) then return 'forbidden'; end if;
  if b.status <> 'confirmed'      then return 'not_confirmed'; end if;
  if b.ended_early_at is not null then return 'already_ended'; end if;

  select timezone into v_tz from public.tenants where id = b.tenant_id;
  v_loc := now() at time zone coalesce(v_tz, 'Asia/Kolkata');
  v_cur_min := (v_loc::date - b.date) * 1440
             + extract(hour from v_loc)::int * 60 + extract(minute from v_loc)::int;

  update public.bookings
     set ended_early_at = now(),
         actual_end_min = greatest(b.start_min + 1, least(v_cur_min, b.end_min))
   where id = p_booking_id;
  return 'ok';
end $$;

-- Online availability: an ended session stops occupying at its early-end minute.
create or replace function public.get_busy_v2(p_tenant text, p_branch text, p_date date, p_token text default null)
returns table (s_min int, e_min int, mine boolean)
language sql stable security definer
set search_path = public, pg_temp as $$
  select bk.start_min, coalesce(bk.actual_end_min, bk.end_min),
         coalesce(p_token is not null and bk.token = p_token, false)
    from public.bookings bk
    join public.tenants  t on t.id = bk.tenant_id
    join public.branches b on b.id = bk.branch_id
   where t.slug = p_tenant and b.code = p_branch and bk.date = p_date
     and bk.status = 'confirmed'
     and (bk.kind <> 'hold' or bk.expires_at > now());
$$;

-- reschedule_booking: no extra buffer after an ended session (block_end_min already says when the room frees).
create or replace function public.reschedule_booking(
  p_booking_id uuid, p_service_option_id uuid default null,
  p_date date default null, p_start_min int default null)
returns text language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  b public.bookings%rowtype; br public.branches%rowtype; o record;
  v_buf int; v_new_end int; v_who text;
  v_new_date date; v_new_start int;
  v_new_dur int; v_new_price int; v_new_sid text; v_new_sname text;
begin
  if auth.uid() is null then return 'no_booking'; end if;
  select * into b from public.bookings where id = p_booking_id and kind = 'booking' for update;
  if not found or not private.staff_ok(b.tenant_id, b.branch_id) then return 'no_booking'; end if;
  if b.status <> 'confirmed' then return 'not_confirmed'; end if;
  v_new_date  := coalesce(p_date, b.date);
  v_new_start := coalesce(p_start_min, b.start_min);
  if p_service_option_id is not null then
    select so.duration_min, so.price, s.code,
           s.name||' ('||so.duration_min||' Mins)' as sname into o
      from public.service_options so join public.services s on s.id = so.service_id
     where so.id = p_service_option_id
       and s.menu_id = (select menu_id from public.branches where id = b.branch_id)
       and s.active and so.active;
    if not found then return 'invalid'; end if;
    v_new_dur := o.duration_min; v_new_price := o.price;
    v_new_sid := o.code; v_new_sname := o.sname;
  else
    v_new_dur := b.duration; v_new_price := b.price;
    v_new_sid := b.service_id; v_new_sname := b.service_name;
  end if;
  if v_new_date = b.date and v_new_start = b.start_min
     and v_new_dur = b.duration and v_new_price = b.price then return 'no_change'; end if;
  v_new_end := v_new_start + v_new_dur;
  select * into br from public.branches where id = b.branch_id;
  if v_new_start < br.open_min or v_new_end > br.close_min then return 'closed'; end if;
  select buffer_mins into v_buf from public.tenants where id = b.tenant_id;
  if b.therapist_id is not null and exists (
    select 1 from public.bookings x where x.id <> b.id
      and x.therapist_id = b.therapist_id and x.date = v_new_date
      and x.kind = 'booking' and x.status = 'confirmed'
      and x.start_min < v_new_end
      and coalesce(x.actual_end_min, x.end_min) > v_new_start
  ) then return 'therapist_busy'; end if;
  if b.therapist_id_2 is not null and exists (
    select 1 from public.bookings x where x.id <> b.id
      and x.date = v_new_date and x.kind = 'booking' and x.status = 'confirmed'
      and x.start_min < v_new_end
      and coalesce(x.actual_end_min, x.end_min) > v_new_start
      and (x.therapist_id = b.therapist_id_2 or x.therapist_id_2 = b.therapist_id_2)
  ) then return 'th2_busy'; end if;
  if b.room_no is not null and exists (
    select 1 from public.bookings x where x.id <> b.id
      and x.branch_id = b.branch_id and x.date = v_new_date and x.room_no = b.room_no
      and x.status = 'confirmed'
      and x.start_min < v_new_end + v_buf
      and x.block_end_min > v_new_start
  ) then return 'room_busy'; end if;
  select u.email into v_who from auth.users u where u.id = auth.uid();
  update public.bookings set
    orig_date         = coalesce(orig_date,        b.date),
    orig_start_min    = coalesce(orig_start_min,   b.start_min),
    orig_service_id   = coalesce(orig_service_id,  b.service_id),
    orig_service_name = coalesce(orig_service_name,b.service_name),
    orig_duration     = coalesce(orig_duration,    b.duration),
    orig_price        = coalesce(orig_price,       b.price),
    date              = v_new_date, start_min = v_new_start, end_min = v_new_end,
    duration          = v_new_dur, price = v_new_price,
    service_id        = v_new_sid, service_name = v_new_sname,
    adjusted_at       = now(), adjusted_by = coalesce(v_who,'staff')
   where id = p_booking_id;
  return 'ok';
exception
  when exclusion_violation then return 'room_busy';
  when sqlstate 'CF001'   then return 'centre_full';
  when sqlstate 'TH001'   then return 'th2_wrong_branch';
  when sqlstate 'TH002'   then return 'th2_busy';
  when sqlstate 'TH003'   then return 'therapist_busy';
end $$;

-- adjust_session: ignore the booked tail of an ended session in the therapist check.
create or replace function public.adjust_session(p_booking_id uuid, p_duration int, p_price int)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  b public.bookings%rowtype; br public.branches%rowtype;
  v_buf int; v_new_end int; v_who text; v_on_menu boolean;
begin
  if auth.uid() is null then return 'no_booking'; end if;
  select * into b from public.bookings where id = p_booking_id and kind = 'booking';
  if not found or not private.staff_ok(b.tenant_id, b.branch_id) then return 'no_booking'; end if;
  if p_duration is null or p_price is null then return 'bad_input'; end if;

  select * into b from public.bookings where id = p_booking_id for update;
  if b.status <> 'confirmed' then return 'not_confirmed'; end if;
  if p_duration = b.duration and p_price = b.price then return 'no_change'; end if;

  select * into br from public.branches where id = b.branch_id;
  select exists (
    select 1 from public.services s join public.service_options so on so.service_id = s.id
     where s.menu_id = br.menu_id and s.code = b.service_id and s.active
       and so.active and so.duration_min = p_duration and so.price = p_price) into v_on_menu;

  if not v_on_menu then
    if not private.is_manager(b.tenant_id) then return 'not_allowed'; end if;
    if p_duration < 15 or p_duration > 240 or p_price < 0 or p_price > 100000 then return 'bad_input'; end if;
  end if;

  v_new_end := b.start_min + p_duration;
  if v_new_end > br.close_min then return 'past_close'; end if;
  select buffer_mins into v_buf from public.tenants where id = b.tenant_id;

  if b.therapist_id is not null and exists (
       select 1 from public.bookings x
        where x.id <> b.id and x.therapist_id = b.therapist_id and x.date = b.date
          and x.kind = 'booking' and x.status = 'confirmed'
          and x.start_min < v_new_end and coalesce(x.actual_end_min, x.end_min) > b.start_min) then
    return 'therapist_busy';
  end if;

  if b.room_no is not null and exists (
       select 1 from public.bookings x
        where x.id <> b.id and x.branch_id = b.branch_id and x.date = b.date and x.room_no = b.room_no
          and x.status = 'confirmed'
          and x.start_min < v_new_end + v_buf and x.block_end_min > b.start_min) then
    return 'room_busy';
  end if;

  select u.email into v_who from auth.users u where u.id = auth.uid();

  update public.bookings set
      orig_duration = coalesce(orig_duration, duration),
      orig_price    = coalesce(orig_price, price),
      duration      = p_duration,
      price         = p_price,
      end_min       = v_new_end,
      service_name  = regexp_replace(service_name, '\(\d+ Mins\)\s*$', '(' || p_duration || ' Mins)'),
      adjusted_at   = now(),
      adjusted_by   = coalesce(v_who, 'staff')
   where id = p_booking_id;
  return 'ok';
exception
  when exclusion_violation then return 'busy';
  when sqlstate 'CF001' then return 'centre_full';
end $$;

commit;
