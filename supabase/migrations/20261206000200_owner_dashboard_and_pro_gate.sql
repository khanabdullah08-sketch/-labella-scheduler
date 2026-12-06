-- ─────────────────────────────────────────────────────────────────────
-- 20261206000200_owner_dashboard_and_pro_gate.sql
-- Owner & Manager Dashboard.
--
--   * tenant_features(tenant_id pk, pro_dashboard bool default false)
--       - owners / managers can only SELECT their own tenant's row
--       - NO insert/update/delete for authenticated/anon → only service_role (Platform Admin) can flip the flag:
--           update public.tenant_features set pro_dashboard = true where tenant_id = '<uuid>';   -- run as service_role
--   * rpc get_dashboard_summary(p_start_date, p_end_date, p_branch_id default null)
--       - owner / manager only (front desk & anon → 'Access denied: Owner or Manager required')
--       - basic KPIs, payment-mode / branch / service / add-on / source splits, daily series, discount drivers
--       - Pro payload (therapist_scorecard, peak_bottlenecks, retention_alerts) is computed ONLY when the tenant's
--         pro_dashboard flag is true; otherwise pro_unlocked=false and those keys are NULL (server-gated, not UI-gated)
--
-- Revenue rules mirror the console (utils.js paymentModeTotals / dvKpi):
--   confirmed bookings only · membership redemptions never revenue · group CHILD = ₹0, PRIMARY carries the group ·
--   [[SP:m1:a1:m2:a2]] split notes honoured · pending (unpaid) not counted · membership_sales added by sale_date.
--   (Partial "[[PAID:..]]" part-payments are approximated by the booking's full net.)
-- Safe to re-run.
-- ─────────────────────────────────────────────────────────────────────

create table if not exists public.tenant_features (
  tenant_id     uuid primary key references public.tenants(id) on delete cascade,
  pro_dashboard boolean not null default false,
  updated_at    timestamptz not null default now()
);
alter table public.tenant_features enable row level security;

drop policy if exists tenant_features_read on public.tenant_features;
create policy tenant_features_read on public.tenant_features
  for select to authenticated
  using (tenant_id = private.my_tenant() and private.is_manager(tenant_id));

revoke all on public.tenant_features from public, anon, authenticated;
grant select on public.tenant_features to authenticated;          -- read only; writes = service_role only
grant all    on public.tenant_features to service_role;

insert into public.tenant_features (tenant_id)
  select id from public.tenants on conflict (tenant_id) do nothing;

create or replace function public.get_dashboard_summary(
  p_start_date date,
  p_end_date   date,
  p_branch_id  uuid default null
)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant   uuid := private.my_tenant();
  v_pro      boolean := false;
  v_days     int;
  v_prev_s   date;
  v_prev_e   date;
  v_branches uuid[];
  v_out      jsonb;
begin
  if auth.uid() is null or v_tenant is null or not private.is_manager(v_tenant) then
    raise exception 'Access denied: Owner or Manager required' using errcode = '42501';
  end if;
  if p_start_date is null or p_end_date is null or p_end_date < p_start_date or p_end_date - p_start_date > 400 then
    raise exception 'Invalid date range' using errcode = '22023';
  end if;

  v_days   := p_end_date - p_start_date + 1;
  v_prev_e := p_start_date - 1;
  v_prev_s := v_prev_e - (v_days - 1);

  select coalesce(array_agg(b.id), '{}') into v_branches
    from public.branches b
   where b.tenant_id = v_tenant and b.active
     and (p_branch_id is null or b.id = p_branch_id)
     and private.staff_ok(v_tenant, b.id);
  if p_branch_id is not null and coalesce(array_length(v_branches, 1), 0) = 0 then
    raise exception 'Access denied: Owner or Manager required' using errcode = '42501';
  end if;

  select coalesce((select f.pro_dashboard from public.tenant_features f where f.tenant_id = v_tenant), false)
    into v_pro;

  with
  raw as (
    select k.*,
           substring(k.notes from '\[\[GRP:([A-Za-z0-9]+):')                       as gid,
           substring(k.notes from '\[\[GRP:[A-Za-z0-9]+:(PRIMARY|CHILD)\]\]')      as grole,
           greatest(k.price + k.addon_amt - k.discount_amt, 0)                     as own_net
      from public.bookings k
     where k.tenant_id = v_tenant and k.kind = 'booking' and k.status = 'confirmed'
       and k.branch_id = any(v_branches)
       and k.date between v_prev_s and p_end_date
  ),
  bk as (
    select r.*,
           case when r.grole = 'CHILD' then 0
                when r.grole = 'PRIMARY' then r.own_net + coalesce((
                       select sum(c.own_net) from raw c where c.gid = r.gid and c.grole = 'CHILD' and c.id <> r.id), 0)
                else r.own_net end                                                  as net,
           substring(r.notes from '\[\[SP:(\w+):\d+:\w+:\d+\]\]')                   as sp_m1,
           substring(r.notes from '\[\[SP:\w+:(\d+):\w+:\d+\]\]')::int              as sp_a1,
           substring(r.notes from '\[\[SP:\w+:\d+:(\w+):\d+\]\]')                   as sp_m2,
           substring(r.notes from '\[\[SP:\w+:\d+:\w+:(\d+)\]\]')::int              as sp_a2
      from raw r
  ),
  cur as (select * from bk where date between p_start_date and p_end_date),
  -- payment parts (membership redemption / pending / group CHILD never revenue)
  pay as (
    select b.id, b.branch_id, b.date,
           case when p.mode = 'upi2' then 'upi' else p.mode end as mode, p.amt
      from bk b
      cross join lateral (
        select m.mode, m.amt from (
          select coalesce(b.sp_m1, b.payment_method) as mode, case when b.sp_m1 is not null then b.sp_a1 else b.net end as amt
          union all
          select b.sp_m2, b.sp_a2 where b.sp_m1 is not null
        ) m where m.mode is not null and m.mode not in ('pending', 'membership') and m.amt > 0
      ) p
     where coalesce(b.grole, '') <> 'CHILD'
  ),
  msr as (
    select s.branch_id, s.sale_date as date, s.amount as amt,
           case when s.payment_mode = 'upi2' then 'upi' else s.payment_mode end as mode
      from public.membership_sales s
     where s.tenant_id = v_tenant and s.branch_id = any(v_branches)
       and s.sale_date between v_prev_s and p_end_date
  ),
  allpay as (select branch_id, date, mode, amt from pay union all select branch_id, date, mode, amt from msr),
  br as (select b.* from public.branches b where b.id = any(v_branches)),
  cap as (select coalesce(sum(rooms * greatest(close_min - open_min, 0)), 0) as per_day,
                 coalesce(sum(rooms), 0) as rooms_total from br),
  kpi as (
    select
      (select coalesce(sum(amt), 0) from allpay where date between p_start_date and p_end_date)              as net,
      (select coalesce(sum(amt), 0) from allpay where date between v_prev_s and v_prev_e)                    as prev,
      (select count(*) from cur)                                                                              as sessions,
      (select count(*) from cur where payment_method = 'membership')                                          as redeemed,
      (select coalesce(sum(discount_amt), 0) from cur where payment_method <> 'membership' and grole is distinct from 'CHILD') as disc,
      (select coalesce(sum(price + addon_amt), 0) from cur where payment_method <> 'membership')             as gross,
      (select coalesce(sum(gst_amt), 0) from cur)                                                             as gst,
      (select coalesce(sum(amt), 0) from pay where date between p_start_date and p_end_date)                  as bk_rev,
      (select count(distinct id) from pay where date between p_start_date and p_end_date)                     as bk_paid,
      (select coalesce(sum(amt), 0) from msr where date between p_start_date and p_end_date)                  as ms_amt,
      (select count(*) from msr where date between p_start_date and p_end_date)                               as ms_cnt,
      (select coalesce(sum(duration), 0) from cur)                                                            as booked_min
  ),
  mode_tot as (
    select mode, sum(amt) as amt from allpay where date between p_start_date and p_end_date group by mode
  ),
  per_branch as (
    select b.id as branch_id, b.name as branch_name,
           coalesce((select sum(amt) from allpay a where a.branch_id = b.id and a.date between p_start_date and p_end_date), 0) as revenue,
           (select count(*) from cur c where c.branch_id = b.id)                                                    as sessions,
           coalesce((select sum(c.discount_amt) from cur c where c.branch_id = b.id and c.payment_method <> 'membership' and c.grole is distinct from 'CHILD'), 0) as discounts,
           coalesce((select sum(a.amt) from pay a where a.branch_id = b.id and a.date between p_start_date and p_end_date), 0) as bk_rev,
           (select count(distinct a.id) from pay a where a.branch_id = b.id and a.date between p_start_date and p_end_date) as bk_paid,
           coalesce((select sum(c.duration) from cur c where c.branch_id = b.id), 0)                                as booked_min,
           b.rooms * greatest(b.close_min - b.open_min, 0) * v_days                                                 as cap_min
      from br b
  ),
  daily as (
    select d::date as day,
           coalesce((select sum(amt) from allpay a where a.date = d::date), 0)                                   as revenue,
           (select count(*) from cur c where c.date = d::date)                                                   as sessions,
           coalesce((select sum(c.discount_amt) from cur c where c.date = d::date and c.payment_method <> 'membership' and c.grole is distinct from 'CHILD'), 0) as discounts,
           coalesce((select sum(amt) from msr m where m.date = d::date), 0)                                      as mem_sales
      from generate_series(p_start_date, p_end_date, interval '1 day') d
  )
  select jsonb_build_object(
    'pro_unlocked', v_pro,
    'period', jsonb_build_object('start', p_start_date, 'end', p_end_date, 'days', v_days,
                                 'prev_start', v_prev_s, 'prev_end', v_prev_e),
    'kpis', (select jsonb_build_object(
        'net_revenue', net,
        'prev_period_net_revenue', prev,
        'completed_sessions', sessions,
        'membership_redemptions', redeemed,
        'avg_ticket', case when bk_paid > 0 then round(bk_rev::numeric / bk_paid) else 0 end,
        'room_occupancy_pct', case when (select per_day from cap) > 0
                                   then round(least(100, booked_min * 100.0 / ((select per_day from cap) * v_days)), 1) else 0 end,
        'membership_sales_amt', ms_amt,
        'membership_sales_count', ms_cnt,
        'gst_collected', gst,
        'discounts_amt', disc,
        'discounts_pct', case when gross > 0 then round(disc * 100.0 / gross, 1) else 0 end,
        'gross_amt', gross) from kpi),
    'payment_split', jsonb_build_object(
        'cash', coalesce((select amt from mode_tot where mode = 'cash'), 0),
        'upi',  coalesce((select amt from mode_tot where mode = 'upi'), 0),
        'card', coalesce((select amt from mode_tot where mode = 'card'), 0)),
    'branches', coalesce((select jsonb_agg(jsonb_build_object(
        'branch_id', branch_id, 'branch_name', branch_name, 'revenue', revenue, 'sessions', sessions,
        'share_pct', case when (select sum(revenue) from per_branch) > 0
                          then round(revenue * 100.0 / (select sum(revenue) from per_branch), 1) else 0 end,
        'discounts', discounts,
        'avg_ticket', case when bk_paid > 0 then round(bk_rev::numeric / bk_paid) else 0 end,
        'occupancy_pct', case when cap_min > 0 then round(least(100, booked_min * 100.0 / cap_min), 1) else 0 end)
        order by revenue desc) from per_branch), '[]'::jsonb),
    'top_services', coalesce((select jsonb_agg(t) from (
        select service_name as name, count(*) as sessions, sum(price)::int as revenue
          from cur where service_name is not null group by service_name order by sum(price) desc, count(*) desc limit 6) t), '[]'::jsonb),
    'top_addons', coalesce((select jsonb_agg(t) from (
        select addon_text as name, count(*) as sessions, sum(addon_amt)::int as revenue
          from cur where addon_amt > 0 and addon_text is not null group by addon_text order by sum(addon_amt) desc limit 6) t), '[]'::jsonb),
    'booking_sources', jsonb_build_object(
        'phone',  (select count(*) from cur where source = 'phone'),
        'walkin', (select count(*) from cur where source = 'walkin'),
        'web',    (select count(*) from cur where source = 'online')),
    'discount_reasons', coalesce((select jsonb_agg(t) from (
        select coalesce(nullif(btrim(discount_text), ''), 'Unspecified') as name, count(*) as sessions, sum(discount_amt)::int as amount
          from cur where discount_amt > 0 and grole is distinct from 'CHILD'
         group by 1 order by sum(discount_amt) desc limit 5) t), '[]'::jsonb),
    'daily', coalesce((select jsonb_agg(jsonb_build_object('date', day, 'revenue', revenue, 'sessions', sessions,
        'discounts', discounts, 'mem_sales', mem_sales) order by day) from daily), '[]'::jsonb),

    -- ── Pro payload: only evaluated when the tenant flag is true (CASE short-circuits the sub-selects) ──
    'therapist_scorecard', case when v_pro then coalesce((select jsonb_agg(t) from (
        select th.name as therapist, th.loc_id as branch,
               count(c.id)::int as sessions,
               case when (select per_day from cap) > 0 then round(least(100, coalesce(sum(c.duration), 0) * 100.0
                    / (greatest((select close_min - open_min from br where br.id = th.branch_id), 1) * v_days)), 1) else 0 end as utilization_pct,
               case when count(c.id) > 0 then round(count(*) filter (where c.therapist_requested) * 100.0 / count(c.id), 1) else 0 end as requested_pct,
               coalesce(sum(c.own_net) filter (where c.payment_method <> 'membership'), 0)::int as revenue,
               round(coalesce(sum(c.own_net) filter (where c.payment_method <> 'membership'), 0) * 0.10)::int as est_commission
          from public.therapists th
          left join cur c on c.therapist_id = th.id
         where th.tenant_id = v_tenant and th.active and th.branch_id = any(v_branches)
         group by th.id, th.name, th.loc_id, th.branch_id
         order by count(c.id) desc, th.name limit 15) t), '[]'::jsonb) end,
    'peak_bottlenecks', case when v_pro then (select jsonb_build_object(
        'by_day', coalesce((select jsonb_agg(jsonb_build_object('dow', w.dow, 'sessions', w.sessions, 'occupancy_pct', w.occ) order by w.dow) from (
            select g.dow, coalesce(x.sessions, 0) as sessions,
                   case when (select per_day from cap) > 0 and g.n > 0
                        then round(least(100, coalesce(x.mins, 0) * 100.0 / ((select per_day from cap) * g.n)), 1) else 0 end as occ
              from (select extract(dow from d)::int as dow, count(*) as n
                      from generate_series(p_start_date, p_end_date, interval '1 day') d group by 1) g
              left join (select extract(dow from date)::int as dow, count(*)::int as sessions, sum(duration) as mins
                           from cur group by 1) x on x.dow = g.dow) w), '[]'::jsonb),
        'by_hour', coalesce((select jsonb_agg(jsonb_build_object('hour', h.hr, 'sessions', h.sessions, 'occupancy_pct', h.occ) order by h.hr) from (
            select hr, (select count(*) from cur c where c.start_min >= hr * 60 and c.start_min < hr * 60 + 60)::int as sessions,
                   case when (select rooms_total from cap) > 0 then round(least(100, coalesce((
                        select sum(greatest(0, least(c.end_min, hr * 60 + 60) - greatest(c.start_min, hr * 60))) from cur c), 0) * 100.0
                        / ((select rooms_total from cap) * 60 * v_days)), 1) else 0 end as occ
              from generate_series((select coalesce(min(open_min) / 60, 8) from br), (select coalesce((max(close_min) - 1) / 60, 21) from br)) hr) h), '[]'::jsonb)
        )) end,
    'retention_alerts', case when v_pro then (select jsonb_build_object(
        'overdue_regulars_count', (select count(*) from (
            select phone from public.bookings
             where tenant_id = v_tenant and branch_id = any(v_branches) and kind = 'booking' and status = 'confirmed' and phone is not null
             group by phone having count(*) >= 3 and max(date) < current_date - 45) o),
        'overdue_regulars', coalesce((select jsonb_agg(t) from (
            select (array_agg(name order by date desc))[1] as name, count(*)::int as visits, max(date) as last_visit
              from public.bookings
             where tenant_id = v_tenant and branch_id = any(v_branches) and kind = 'booking' and status = 'confirmed' and phone is not null
             group by phone having count(*) >= 3 and max(date) < current_date - 45
             order by count(*) desc limit 8) t), '[]'::jsonb),
        'expiring_memberships_count', (select count(*) from public.memberships m
             where m.tenant_id = v_tenant and m.branch_id = any(v_branches) and m.active and m.remaining_sessions > 0
               and m.expires_on is not null and m.expires_on between current_date and current_date + 14),
        'expiring_memberships', coalesce((select jsonb_agg(t) from (
            select m.holder_name as name, m.code, m.remaining_sessions as remaining, m.expires_on
              from public.memberships m
             where m.tenant_id = v_tenant and m.branch_id = any(v_branches) and m.active and m.remaining_sessions > 0
               and m.expires_on is not null and m.expires_on between current_date and current_date + 14
             order by m.expires_on limit 8) t), '[]'::jsonb),
        'lost_revenue', (select jsonb_build_object(
            'noshow_count', count(*) filter (where status = 'noshow'),
            'noshow_amt', coalesce(sum(price) filter (where status = 'noshow'), 0),
            'cancelled_count', count(*) filter (where status = 'cancelled'),
            'cancelled_amt', coalesce(sum(price) filter (where status = 'cancelled'), 0))
          from public.bookings
         where tenant_id = v_tenant and branch_id = any(v_branches) and kind = 'booking'
           and status in ('noshow', 'cancelled') and date between p_start_date and p_end_date)
        )) end
  ) into v_out;

  return v_out;
end $$;

revoke all on function public.get_dashboard_summary(date, date, uuid) from public, anon;
grant execute on function public.get_dashboard_summary(date, date, uuid) to authenticated;
