-- ─────────────────────────────────────────────────────────────────────
-- 20261206000100_branch_room_names.sql
-- Admin → Rooms & Hours: add / rename / remove rooms per branch.
--
--   * branches.room_names text[]  — optional display names, index 1 = Room 1 ('' / missing = "Room N").
--     Bookings keep storing the room NUMBER (bookings.room_no); only the label changes.
--   * rpc manager_update_branch_rooms(p_branch_id uuid, p_rooms int, p_room_names text[])
--       owner / manager only; 1–30 rooms; names ≤ 40 chars; refuses to drop a room that still has a
--       confirmed booking today or later ('room_in_use'). Returns 'ok' | 'forbidden' | 'not_found' |
--       'invalid' | 'room_in_use'.
--   * get_catalog() now also returns "roomNames" per branch, so the booking page and the staff console
--     pick up the new room count + names on the next load (the tenant config stays the offline fallback).
-- Safe to re-run.
-- ─────────────────────────────────────────────────────────────────────

alter table public.branches add column if not exists room_names text[] not null default '{}';

create or replace function public.manager_update_branch_rooms(
  p_branch_id  uuid,
  p_rooms      int,
  p_room_names text[]
)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := private.my_tenant();
  b        public.branches%rowtype;
  v_names  text[] := '{}';
  v_name   text;
  i        int;
begin
  if auth.uid() is null or v_tenant is null then return 'forbidden'; end if;
  if not private.is_manager(v_tenant) then return 'forbidden'; end if;
  if p_rooms is null or p_rooms < 1 or p_rooms > 30 then return 'invalid'; end if;

  select * into b from public.branches where id = p_branch_id and tenant_id = v_tenant and active;
  if not found then return 'not_found'; end if;
  if not private.staff_ok(v_tenant, b.id) then return 'forbidden'; end if;

  -- names: trimmed, max 40 chars, exactly p_rooms entries ('' = default "Room N")
  for i in 1..p_rooms loop
    v_name := btrim(coalesce(p_room_names[i], ''));
    if length(v_name) > 40 then return 'invalid'; end if;
    v_names := v_names || v_name;
  end loop;

  -- never strand a booking: a removed room must have no confirmed booking today or later
  if p_rooms < b.rooms and exists (
       select 1 from public.bookings k
        where k.branch_id = b.id and k.status = 'confirmed' and k.date >= current_date and k.room_no > p_rooms) then
    return 'room_in_use';
  end if;

  update public.branches set rooms = p_rooms, room_names = v_names where id = b.id and tenant_id = v_tenant;
  return 'ok';
end $$;

revoke all on function public.manager_update_branch_rooms(uuid, int, text[]) from public, anon;
grant execute on function public.manager_update_branch_rooms(uuid, int, text[]) to authenticated;

-- get_catalog: same as 20261119000500 plus "roomNames"
create or replace function public.get_catalog(p_slug text)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'tenant', jsonb_build_object('slug', t.slug, 'name', t.name, 'refPrefix', t.ref_prefix,
      'rules', jsonb_build_object('holdMinutes', t.hold_minutes, 'bufferMins', t.buffer_mins,
        'leadMins', t.lead_mins, 'slotStep', t.slot_step, 'bookingDays', t.booking_window_days,
        'therapistMax', t.therapist_daily_cap)),
    'branches', coalesce((
      select jsonb_agg(jsonb_build_object('id', b.code, 'name', b.name, 'shortName', b.short_name,
               'city', b.city, 'phone', b.phone, 'address', b.address, 'rooms', b.rooms,
               'roomNames', to_jsonb(b.room_names),
               'openMin', b.open_min, 'closeMin', b.close_min, 'menu', m.code)
             order by b.sort, b.code)
        from public.branches b join public.menus m on m.id = b.menu_id
       where b.tenant_id = t.id and b.active), '[]'::jsonb),
    'menus', coalesce((
      select jsonb_object_agg(m.code, coalesce((
        select jsonb_agg(jsonb_build_object('id', s.code, 'cat', s.category, 'name', s.name,
                 'desc', s.description,
                 'options', coalesce((select jsonb_agg(jsonb_build_object('id', o.id,
                                                                         'duration', o.duration_min,
                                                                         'price', o.price)
                                                       order by o.sort, o.duration_min)
                                        from public.service_options o
                                       where o.service_id = s.id and o.active), '[]'::jsonb))
               order by s.sort, s.code)
          from public.services s where s.menu_id = m.id and s.active), '[]'::jsonb))
        from public.menus m where m.tenant_id = t.id), '{}'::jsonb)
  )
  from public.tenants t
  where t.slug = p_slug and t.active;
$$;
