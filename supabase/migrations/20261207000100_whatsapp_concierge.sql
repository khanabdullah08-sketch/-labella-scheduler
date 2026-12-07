-- =====================================================================
-- WhatsApp AI concierge. Additive only: two nullable columns, one index, one service-role function.
-- Existing console / web inserts do not name these columns, so they behave as before.
-- booking_source is deliberately NOT "not null": the Thalasso cut-over import inserts NULL for columns it does not know.
-- (bookings.source still says online / phone / walkin; booking_source records the channel.)
-- =====================================================================
alter table public.bookings
  add column if not exists booking_source text default 'console',
  add column if not exists wa_message_id  text;     -- Meta re-delivers webhooks: one message = one booking

create unique index if not exists bookings_wa_message_uq
  on public.bookings (tenant_id, wa_message_id) where wa_message_id is not null;

-- Room, hours, price and date rules come from create_hold_v2 / confirm_booking_v2 (same as the website);
-- therapist capacity is checked here. All in one transaction.
create or replace function public.whatsapp_create_booking(
  p_tenant text, p_branch text, p_date date, p_start int, p_service text, p_duration int,
  p_name text, p_phone text, p_message_id text)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  t public.tenants%rowtype;
  h public.bookings%rowtype;
  v_token text;
  v_status text;
  v_res jsonb;
  v_staff int;
  v_need int;
  v_peak int;
  c_two constant text := 'four hands|couple';   -- treatments that occupy two therapists
begin
  select * into t from public.tenants where slug = p_tenant and active;
  if not found or coalesce(p_message_id, '') = '' then return jsonb_build_object('status', 'invalid'); end if;
  v_token := 'wa-' || md5(p_message_id);
  perform pg_advisory_xact_lock(hashtextextended(t.id::text || v_token, 0));

  select * into h from public.bookings where tenant_id = t.id and wa_message_id = p_message_id;
  if found then
    return jsonb_build_object('status', 'ok', 'ref', h.ref, 'price', h.price, 'duplicate', true);
  end if;

  v_status := public.create_hold_v2(p_tenant, p_branch, p_date, p_start, p_service, p_duration, v_token, null);
  if v_status <> 'ok' then return jsonb_build_object('status', v_status); end if;
  select * into h from public.bookings where tenant_id = t.id and token = v_token and kind = 'hold';

  -- Therapists expected for this slot: active, not on leave, shift (when entered) covers it.
  -- A branch with no therapists registered is limited by rooms only.
  if exists (select 1 from public.therapists where branch_id = h.branch_id and active) then
    select count(*) into v_staff
      from public.therapists th
      left join public.therapist_days d on d.therapist_id = th.id and d.date = p_date
     where th.branch_id = h.branch_id and th.active
       and not coalesce(d.on_leave, false)
       and coalesce(d.arrival_min <= h.start_min, true)
       and coalesce(d.shift_end_min >= h.end_min, true);

    v_need := case when h.service_name ~* c_two then 2 else 1 end;

    -- busiest moment inside the new slot, in therapists
    select coalesce(max(load), 0) into v_peak from (
      select (select coalesce(sum(case when y.therapist_id_2 is not null or y.service_name ~* c_two then 2 else 1 end), 0)
                from public.bookings y
               where y.branch_id = h.branch_id and y.date = p_date and y.id <> h.id
                 and y.status = 'confirmed' and (y.kind = 'booking' or y.expires_at > now())
                 and y.start_min <= p.m and y.end_min > p.m) as load
        from (select h.start_min as m
              union
              select x.start_min from public.bookings x
               where x.branch_id = h.branch_id and x.date = p_date
                 and x.start_min > h.start_min and x.start_min < h.end_min) p
    ) q;

    if v_peak + v_need > v_staff then
      delete from public.bookings where id = h.id;
      return jsonb_build_object('status', 'no_therapist');
    end if;
  end if;

  v_res := public.confirm_booking_v2(p_tenant, v_token, p_name, p_phone, 'Booked via WhatsApp');
  if v_res->>'status' <> 'ok' then
    delete from public.bookings where id = h.id;
    return v_res;
  end if;

  update public.bookings set booking_source = 'whatsapp_ai', wa_message_id = p_message_id where id = h.id;
  return v_res || jsonb_build_object('price', h.price);
end $$;

revoke all on function public.whatsapp_create_booking(text, text, date, int, text, int, text, text, text)
  from public, anon, authenticated;
grant execute on function public.whatsapp_create_booking(text, text, date, int, text, int, text, text, text),
  public.get_catalog(text)
  to service_role;
