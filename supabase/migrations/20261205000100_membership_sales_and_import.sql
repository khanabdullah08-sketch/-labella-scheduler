-- =====================================================================
-- 20261205000100  Membership sales (daily revenue) + New / Renewed form + branch-locked bulk import
--   * memberships: purchase_date, purchase_type ('new' | 'renewed')   (existing rows back-filled from created_at)
--   * membership_sales: one row per New / Renewed purchase with Amount > 0 (branch, sale_date, amount, payment_mode).
--     The Day View header adds these to Net Revenue and the Cash / UPI / Card totals for that branch + date.
--     Redeeming a membership on a booking is NOT revenue (the client excludes payment_method = 'membership').
--   * rpc save_membership_purchase  — Admin → Memberships form (any staff of the branch)
--   * rpc import_memberships        — Admin → Memberships Excel / CSV upload (owner / manager only), every row locked
--                                     to ONE branch; upsert by M-No (code) within that branch
-- Run once in the Supabase SQL editor. Safe to re-run (if not exists / create or replace).
-- =====================================================================

-- ---------------------------------------------------------------------
-- Part 1: purchase date + type on memberships
-- ---------------------------------------------------------------------
alter table public.memberships add column if not exists purchase_date date;
alter table public.memberships add column if not exists purchase_type text not null default 'new';

-- back-fill in the tenant's own time zone (never "today", so old packages do not count as today's revenue)
update public.memberships m
   set purchase_date = (m.created_at at time zone coalesce(t.timezone, 'Asia/Kolkata'))::date
  from public.tenants t
 where t.id = m.tenant_id and m.purchase_date is null;

alter table public.memberships alter column purchase_date set default current_date;
alter table public.memberships alter column purchase_date set not null;

do $$ begin
  alter table public.memberships add constraint memberships_purchase_type_check check (purchase_type in ('new','renewed'));
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------
-- Part 2: membership_sales (revenue ledger for package purchases)
-- ---------------------------------------------------------------------
create table if not exists public.membership_sales (
  id             uuid        primary key default gen_random_uuid(),
  tenant_id      uuid        not null references public.tenants(id) on delete cascade,
  branch_id      uuid        not null,
  membership_id  uuid        not null references public.memberships(id) on delete cascade,
  sale_date      date        not null,
  purchase_type  text        not null check (purchase_type in ('new','renewed')),
  amount         int         not null check (amount > 0),
  payment_mode   text        not null check (payment_mode in ('cash','upi','card')),
  created_by     uuid        references auth.users(id) on delete set null,
  created_at     timestamptz not null default now(),
  foreign key (branch_id, tenant_id) references public.branches(id, tenant_id)
);
create index if not exists membership_sales_branch_date_idx on public.membership_sales (branch_id, sale_date);

alter table public.membership_sales enable row level security;
grant select on public.membership_sales to authenticated;          -- writes only through the SECURITY DEFINER rpcs below
drop policy if exists msales_read on public.membership_sales;
create policy msales_read on public.membership_sales
  for select to authenticated
  using (private.staff_ok(tenant_id, branch_id));

-- ---------------------------------------------------------------------
-- Part 3: save_membership_purchase  (New or Renewed, one package)
--   New:     inserts the membership (code blank → next M-N / GC-N); 'code_exists' if the M-No is taken in that branch.
--   Renewed: updates the branch's existing M-No (sessions, expiry, purchase date; amount_paid accumulates);
--            if that M-No does not exist yet in the branch it is created with purchase_type 'renewed'.
--   Amount > 0 needs payment mode cash / upi / card and writes a membership_sales row (today's revenue when the
--   purchase date is today). Amount 0 = legacy migration: payment_mode 'legacy', no sale row.
-- ---------------------------------------------------------------------
create or replace function public.save_membership_purchase(
  p_branch_id          uuid,
  p_kind               text,
  p_code               text,
  p_holder_name        text,
  p_phone              text,
  p_total_sessions     int,
  p_remaining_sessions int,
  p_amount_paid        int,
  p_payment_mode       text,
  p_purchase_date      date,
  p_expires_on         date,
  p_purchase_type      text,
  p_notes              text default null
)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  v_tenant uuid := private.my_tenant();
  v_prefix text;
  v_max_n  int;
  v_code   text;
  v_amt    int  := coalesce(p_amount_paid, 0);
  v_rem    int  := coalesce(p_remaining_sessions, p_total_sessions);
  v_mode   text := case when coalesce(p_amount_paid, 0) > 0 then p_payment_mode else 'legacy' end;
  v_date   date := coalesce(p_purchase_date, current_date);
  m        public.memberships%rowtype;
  v_id     uuid;
begin
  if auth.uid() is null or v_tenant is null or not private.staff_ok(v_tenant, p_branch_id) then
    return jsonb_build_object('status','forbidden');
  end if;
  if p_kind not in ('membership','gift_certificate')            then return jsonb_build_object('status','invalid_kind'); end if;
  if p_purchase_type not in ('new','renewed')                    then return jsonb_build_object('status','invalid_type'); end if;
  if p_total_sessions is null or p_total_sessions <= 0           then return jsonb_build_object('status','invalid_sessions'); end if;
  if v_rem < 0 or v_rem > p_total_sessions                       then return jsonb_build_object('status','invalid_remaining'); end if;
  if v_amt < 0                                                   then return jsonb_build_object('status','invalid_amount'); end if;
  if v_amt > 0 and coalesce(p_payment_mode,'') not in ('cash','upi','card') then
    return jsonb_build_object('status','invalid_payment_mode');
  end if;
  if p_holder_name is null or length(trim(p_holder_name)) < 1    then return jsonb_build_object('status','invalid_name'); end if;

  v_prefix := case when p_kind = 'membership' then 'M' else 'GC' end;
  if p_code is null or trim(p_code) = '' then
    select coalesce(max((regexp_match(code, '^' || v_prefix || '-([0-9]+)$'))[1]::int), 0) into v_max_n
      from public.memberships
     where tenant_id = v_tenant and branch_id = p_branch_id and code ~ ('^' || v_prefix || '-[0-9]+$');
    v_code := v_prefix || '-' || (v_max_n + 1);
  else
    v_code := upper(trim(p_code));
  end if;

  select * into m from public.memberships
   where tenant_id = v_tenant and branch_id = p_branch_id and upper(code) = v_code
   for update;

  if found and p_purchase_type = 'new' then
    return jsonb_build_object('status','code_exists','code',v_code);
  end if;

  if found then                                                   -- renewal of an existing M-No
    update public.memberships set
      holder_name        = left(trim(p_holder_name), 120),
      phone              = coalesce(nullif(trim(p_phone), ''), phone),
      total_sessions     = p_total_sessions,
      remaining_sessions = v_rem,
      amount_paid        = amount_paid + v_amt,
      payment_mode       = case when v_amt > 0 then v_mode else payment_mode end,
      expires_on         = p_expires_on,
      purchase_date      = v_date,
      purchase_type      = 'renewed',
      active             = true,
      notes              = coalesce(nullif(trim(coalesce(p_notes, '')), ''), notes)
    where id = m.id;
    v_id := m.id;
    insert into public.membership_ledger (tenant_id, membership_id, booking_id, sessions_delta, reason, created_by)
    values (v_tenant, v_id, null, v_rem - m.remaining_sessions, 'renewed – ' || v_code, auth.uid());
  else
    insert into public.memberships (
      tenant_id, branch_id, kind, code, holder_name, phone, total_sessions, remaining_sessions,
      amount_paid, payment_mode, notes, expires_on, active, created_by, purchase_date, purchase_type
    ) values (
      v_tenant, p_branch_id, p_kind, v_code, left(trim(p_holder_name), 120), coalesce(nullif(trim(p_phone), ''), 'NA'),
      p_total_sessions, v_rem, v_amt, v_mode, nullif(trim(coalesce(p_notes, '')), ''), p_expires_on, true, auth.uid(),
      v_date, p_purchase_type
    ) returning id into v_id;
    insert into public.membership_ledger (tenant_id, membership_id, booking_id, sessions_delta, reason, created_by)
    values (v_tenant, v_id, null, v_rem, p_purchase_type || ' – ' || v_code, auth.uid());
  end if;

  if v_amt > 0 then
    insert into public.membership_sales (tenant_id, branch_id, membership_id, sale_date, purchase_type, amount, payment_mode, created_by)
    values (v_tenant, p_branch_id, v_id, v_date, p_purchase_type, v_amt, v_mode, auth.uid());
  end if;

  return jsonb_build_object('status','ok','id',v_id,'code',v_code);
end $$;

-- ---------------------------------------------------------------------
-- Part 4: import_memberships  (owner / manager; one branch per batch)
--   p_rows: [{ code, holder_name, phone, amount, total_sessions, remaining_sessions,
--              purchase_date (YYYY-MM-DD), expires_on (YYYY-MM-DD | null), purchase_type ('new'|'renewed'),
--              payment_mode ('cash'|'upi'|'card', used only when amount > 0) }]
--   Upsert by M-No within the branch. Amount 0 / blank → amount_paid 0, payment_mode 'legacy', no revenue.
--   Amount > 0 → one membership_sales row on its purchase date (re-importing the same row does not add it twice).
--   Bad rows are skipped and reported; good rows are still imported.
-- ---------------------------------------------------------------------
create or replace function public.import_memberships(p_branch_id uuid, p_rows jsonb)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  v_tenant uuid := private.my_tenant();
  r        jsonb;
  i        int := 0;
  v_code   text; v_name text; v_phone text; v_amt int; v_tot int; v_rem int;
  v_pdate  date; v_exp date; v_type text; v_mode text; v_kind text;
  m        public.memberships%rowtype;
  v_id     uuid;
  n_ins    int := 0; n_upd int := 0; n_sales int := 0;
  v_errors jsonb := '[]'::jsonb;
begin
  if auth.uid() is null or v_tenant is null or not private.is_manager(v_tenant)
     or not private.staff_ok(v_tenant, p_branch_id) then
    return jsonb_build_object('status','forbidden');
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    return jsonb_build_object('status','no_rows');
  end if;
  if jsonb_array_length(p_rows) > 2000 then
    return jsonb_build_object('status','too_many_rows');
  end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1;
    begin
      v_code  := upper(trim(coalesce(r->>'code', '')));
      v_name  := left(trim(coalesce(r->>'holder_name', '')), 120);
      v_phone := coalesce(nullif(trim(coalesce(r->>'phone', '')), ''), 'NA');
      v_amt   := coalesce(nullif(r->>'amount', '')::int, 0);
      v_tot   := (r->>'total_sessions')::int;
      v_rem   := coalesce(nullif(r->>'remaining_sessions', '')::int, v_tot);
      v_pdate := coalesce(nullif(r->>'purchase_date', '')::date, current_date);
      v_exp   := nullif(r->>'expires_on', '')::date;
      v_type  := lower(coalesce(nullif(r->>'purchase_type', ''), 'new'));
      v_mode  := case when v_amt > 0 then lower(coalesce(nullif(r->>'payment_mode', ''), 'cash')) else 'legacy' end;
      v_kind  := case when v_code like 'GC-%' then 'gift_certificate' else 'membership' end;

      if v_code = '' or v_name = '' or v_tot is null or v_tot <= 0 or v_rem < 0 or v_rem > v_tot or v_amt < 0
         or v_type not in ('new','renewed') or v_mode not in ('cash','upi','card','legacy') then
        v_errors := v_errors || jsonb_build_object('row', i, 'code', v_code, 'reason', 'invalid');
        continue;
      end if;

      select * into m from public.memberships
       where tenant_id = v_tenant and branch_id = p_branch_id and upper(code) = v_code for update;
      if found then
        update public.memberships set
          holder_name = v_name, phone = v_phone, total_sessions = v_tot, remaining_sessions = v_rem,
          amount_paid = v_amt, payment_mode = v_mode, expires_on = v_exp, purchase_date = v_pdate,
          purchase_type = v_type, kind = v_kind, active = true
        where id = m.id;
        v_id := m.id; n_upd := n_upd + 1;
        if v_rem <> m.remaining_sessions then
          insert into public.membership_ledger (tenant_id, membership_id, booking_id, sessions_delta, reason, created_by)
          values (v_tenant, v_id, null, v_rem - m.remaining_sessions, 'import update – ' || v_code, auth.uid());
        end if;
      else
        insert into public.memberships (
          tenant_id, branch_id, kind, code, holder_name, phone, total_sessions, remaining_sessions,
          amount_paid, payment_mode, expires_on, active, created_by, purchase_date, purchase_type
        ) values (
          v_tenant, p_branch_id, v_kind, v_code, v_name, v_phone, v_tot, v_rem,
          v_amt, v_mode, v_exp, true, auth.uid(), v_pdate, v_type
        ) returning id into v_id;
        n_ins := n_ins + 1;
        insert into public.membership_ledger (tenant_id, membership_id, booking_id, sessions_delta, reason, created_by)
        values (v_tenant, v_id, null, v_rem, 'import – ' || v_code, auth.uid());
      end if;

      if v_amt > 0 and not exists (select 1 from public.membership_sales s
                                    where s.membership_id = v_id and s.sale_date = v_pdate and s.amount = v_amt) then
        insert into public.membership_sales (tenant_id, branch_id, membership_id, sale_date, purchase_type, amount, payment_mode, created_by)
        values (v_tenant, p_branch_id, v_id, v_pdate, v_type, v_amt, v_mode, auth.uid());
        n_sales := n_sales + 1;
      end if;
    exception when others then
      v_errors := v_errors || jsonb_build_object('row', i, 'code', v_code, 'reason', sqlerrm);
    end;
  end loop;

  return jsonb_build_object('status','ok','inserted',n_ins,'updated',n_upd,'sales',n_sales,'errors',v_errors);
end $$;

revoke all on function
  public.save_membership_purchase(uuid,text,text,text,text,int,int,int,text,date,date,text,text),
  public.import_memberships(uuid,jsonb)
from public, anon;
grant execute on function
  public.save_membership_purchase(uuid,text,text,text,text,int,int,int,text,date,date,text,text),
  public.import_memberships(uuid,jsonb)
to authenticated;
