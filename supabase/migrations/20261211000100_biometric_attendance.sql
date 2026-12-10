-- ======================================================================
-- 20261211000100_biometric_attendance.sql
--
-- Fingerprint attendance for therapists (ZKTeco ADMS machines via the Cognitive Systems receiver).
-- PRODUCTION-READY, NOT YET APPROVED FOR PRODUCTION. Everything is OFF by default:
-- nothing changes for a branch until a device is registered, its secret provisioned, staff mapped
-- and the branch switched on. Rollback: supabase/rollback/20261211000100_biometric_attendance_down.sql
--
-- Approved attendance rules (10 Dec 2026, do not change without the owner's approval):
--   * the first scan of the day logs the therapist in (arrival = scan minute; rotation unchanged:
--     arrival_min, then seq)
--   * further scans < 10 minutes after login are ignored
--   * a scan >= 10 minutes after login logs the therapist out (shift_end_min = scan minute),
--     even if sessions are still booked; bookings are never cancelled or reassigned
--   * after a logout only a manager's Reopen reactivates the therapist; the 10 minutes then count
--     from the Reopen
--   * no late-arrival tracking; manual login / logout stay available; managers are never mapped
--
-- Safety rules for delayed or replayed events (they are kept for review, never applied):
--   * held_late     : received more than 15 minutes after the scan
--   * out_of_order  : older than a punch already applied to that therapist today
--   * superseded    : older than a manual roster change for that therapist today
--   * before_enabled: scanned before the branch was switched on
-- Every punch is stored once (idempotent by event key) with its result: the audit history.
-- ======================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------- tables
create table public.biometric_settings (
  branch_id   uuid primary key,
  tenant_id   uuid not null,
  enabled     boolean not null default false,
  enabled_at  timestamptz,                       -- punches scanned before this never change anyone
  updated_at  timestamptz not null default now(),
  foreign key (branch_id, tenant_id) references public.branches(id, tenant_id) on delete cascade
);

create table public.biometric_devices (
  device_sn   text primary key check (device_sn ~ '^[A-Za-z0-9]{6,32}$'),
  tenant_id   uuid not null,
  branch_id   uuid not null,
  label       text not null default '' check (length(label) <= 60),
  secret_hash text check (secret_hash ~ '^[0-9a-f]{64}$'),   -- sha256 of the receiver's per-device secret;
  active      boolean not null default true,                 -- null = every request refused (no trust on first use)
  created_at  timestamptz not null default now(),
  paired_at   timestamptz,
  foreign key (branch_id, tenant_id) references public.branches(id, tenant_id) on delete cascade
);

-- staff ID on the machine -> therapist, per branch (several machines in one branch share the IDs,
-- and a replacement machine keeps the mapping)
create table public.biometric_links (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  branch_id      uuid not null,
  device_pin     text not null check (device_pin ~ '^[A-Za-z0-9]{1,24}$'),
  therapist_id   uuid not null references public.therapists(id) on delete cascade,
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  deactivated_at timestamptz,
  foreign key (branch_id, tenant_id) references public.branches(id, tenant_id) on delete cascade
);
create unique index biometric_links_pin_uq       on public.biometric_links (branch_id, device_pin) where active;
create unique index biometric_links_therapist_uq on public.biometric_links (branch_id, therapist_id) where active;

-- audit history: every punch once, with what it did
create table public.biometric_punches (
  event_key    text primary key check (length(event_key) between 16 and 64),
  tenant_id    uuid,
  branch_id    uuid,
  device_sn    text not null,
  device_pin   text not null,
  punched_at   timestamptz not null,
  received_at  timestamptz not null default now(),
  therapist_id uuid,
  result       text not null default 'received'
);
create index biometric_punches_branch_idx on public.biometric_punches (branch_id, punched_at desc);

-- per therapist per day: last applied punch and last manual roster change (ordering guards)
create table public.biometric_day_state (
  therapist_id   uuid not null references public.therapists(id) on delete cascade,
  date           date not null,
  last_punch_at  timestamptz,
  last_manual_at timestamptz,
  primary key (therapist_id, date)
);

-- configuration changes (switch, devices, mappings)
create table public.biometric_audit (
  id        bigint generated always as identity primary key,
  tenant_id uuid,
  branch_id uuid,
  at        timestamptz not null default now(),
  actor     uuid,                                -- auth.uid(); null = platform admin (SQL editor / service role)
  action    text not null,
  detail    jsonb not null default '{}'::jsonb
);

-- device health, reported by the receiver's monitor; staff of the branch may read it (console indicator)
create table public.biometric_device_health (
  device_sn   text primary key references public.biometric_devices(device_sn) on delete cascade,
  tenant_id   uuid not null,
  branch_id   uuid not null,
  state       text not null check (state in ('online','unstable','offline','rejected','forwarding_failed','delayed','unknown')),
  detail      jsonb not null default '{}'::jsonb,
  reported_at timestamptz not null default now()
);

alter table public.biometric_settings      enable row level security;
alter table public.biometric_devices       enable row level security;
alter table public.biometric_links         enable row level security;
alter table public.biometric_punches       enable row level security;
alter table public.biometric_day_state     enable row level security;
alter table public.biometric_audit         enable row level security;
alter table public.biometric_device_health enable row level security;
revoke all on public.biometric_settings, public.biometric_devices, public.biometric_links, public.biometric_punches,
              public.biometric_day_state, public.biometric_audit, public.biometric_device_health from anon, authenticated;
grant select (device_sn, branch_id, state, reported_at) on public.biometric_device_health to authenticated;
create policy biometric_health_read on public.biometric_device_health for select to authenticated
  using (private.staff_ok(tenant_id, branch_id));

-- ---------------------------------------------------------------- manual-change tracking
-- Records manual roster changes (console, manager) so older punches can never override them.
-- Never blocks the roster write: any error here is swallowed.
create or replace function private.biometric_note_manual()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(current_setting('biometric.applying', true), '') = 'on' then return null; end if;
  begin
    insert into public.biometric_day_state (therapist_id, date, last_manual_at)
    values (new.therapist_id, new.date, now())
    on conflict (therapist_id, date) do update set last_manual_at = excluded.last_manual_at;
  exception when others then null;
  end;
  return null;
end $$;

create trigger therapist_days_biometric_manual_ins
  after insert on public.therapist_days
  for each row when (new.arrival_min is not null or new.shift_end_min is not null or new.on_leave)
  execute function private.biometric_note_manual();
create trigger therapist_days_biometric_manual_upd
  after update on public.therapist_days
  for each row when (old.arrival_min is distinct from new.arrival_min
                  or old.shift_end_min is distinct from new.shift_end_min
                  or old.on_leave is distinct from new.on_leave)
  execute function private.biometric_note_manual();

-- ---------------------------------------------------------------- receiver entry points (anon + device secret)
create or replace function private.biometric_device(p_sn text, p_secret text)
returns public.biometric_devices
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare d public.biometric_devices;
begin
  if p_secret is null or length(p_secret) < 32 or p_sn is null then return null; end if;
  select * into d from public.biometric_devices where device_sn = p_sn and active;
  if not found or d.secret_hash is null
     or d.secret_hash <> encode(extensions.digest(p_secret, 'sha256'), 'hex') then return null; end if;
  return d;
end $$;

create or replace function public.biometric_checkin(
  p_sn text, p_secret text, p_event_key text, p_pin text, p_punched_at timestamptz)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  c_logout_after constant int := 10;       -- minutes after login (or Reopen) before a scan logs out
  c_late_limit   constant interval := interval '15 minutes';
  v_dev   public.biometric_devices;
  v_set   public.biometric_settings;
  v_tz    text;
  v_th    uuid;
  v_local timestamp;
  v_min   int;
  v_day   public.therapist_days;
  v_st    public.biometric_day_state;
  v_since int;
  v_res   text;
begin
  v_dev := private.biometric_device(p_sn, p_secret);
  if v_dev.device_sn is null then return 'unauthorized'; end if;
  if p_event_key is null or length(p_event_key) not between 16 and 64 or p_punched_at is null
     or p_pin is null or p_pin !~ '^[A-Za-z0-9]{1,24}$' then return 'bad_request'; end if;

  insert into public.biometric_punches (event_key, tenant_id, branch_id, device_sn, device_pin, punched_at)
  values (p_event_key, v_dev.tenant_id, v_dev.branch_id, p_sn, p_pin, p_punched_at)
  on conflict (event_key) do nothing;
  if not found then return 'duplicate'; end if;

  select t.timezone into v_tz from public.tenants t where t.id = v_dev.tenant_id;
  v_tz    := coalesce(v_tz, 'Asia/Kolkata');
  v_local := p_punched_at at time zone v_tz;
  v_min   := extract(hour from v_local)::int * 60 + extract(minute from v_local)::int;
  select * into v_set from public.biometric_settings where branch_id = v_dev.branch_id;
  select l.therapist_id into v_th from public.biometric_links l
    join public.therapists th on th.id = l.therapist_id and th.branch_id = v_dev.branch_id and th.active
   where l.branch_id = v_dev.branch_id and l.device_pin = p_pin and l.active;

  if v_set.enabled is not true then v_res := 'disabled';
  elsif p_punched_at < v_set.enabled_at then v_res := 'before_enabled';
  elsif v_th is null then v_res := 'unmapped';
  elsif p_punched_at > now() + interval '10 minutes' then v_res := 'future';
  elsif v_local::date <> (now() at time zone v_tz)::date then v_res := 'not_today';
  elsif now() - p_punched_at > c_late_limit then v_res := 'held_late';
  else
    -- one punch at a time per therapist and day (concurrent requests)
    perform pg_advisory_xact_lock(hashtextextended(v_th::text || v_local::date::text, 0));
    select * into v_st from public.biometric_day_state where therapist_id = v_th and date = v_local::date;
    if v_st.last_punch_at is not null and p_punched_at < v_st.last_punch_at then v_res := 'out_of_order';
    elsif v_st.last_manual_at is not null and p_punched_at < v_st.last_manual_at then v_res := 'superseded';
    else
      perform set_config('biometric.applying', 'on', true);
      select * into v_day from public.therapist_days where therapist_id = v_th and date = v_local::date for update;
      if not found then
        begin
          insert into public.therapist_days (tenant_id, loc_id, therapist_id, date, arrival_min, shift_end_min)
          select v_dev.tenant_id, b.code, v_th, v_local::date, v_min, null from public.branches b where b.id = v_dev.branch_id;
          v_res := 'checked_in';
        exception when others then v_res := 'roster_error';   -- e.g. daily cap reached: kept for review, never retried forever
        end;
      elsif v_day.on_leave then v_res := 'on_leave';
      elsif v_day.shift_end_min is not null then v_res := 'logged_out';      -- only a manager's Reopen brings them back
      elsif v_day.arrival_min is null then
        begin
          update public.therapist_days set arrival_min = v_min where id = v_day.id;
          v_res := 'checked_in';
        exception when others then v_res := 'roster_error';
        end;
      else
        -- minutes since login, or since the last manual change (Reopen / arrival edit) if that was later
        v_since := v_min - greatest(v_day.arrival_min,
                     coalesce(case when (v_st.last_manual_at at time zone v_tz)::date = v_local::date
                                   then extract(hour from v_st.last_manual_at at time zone v_tz)::int * 60
                                      + extract(minute from v_st.last_manual_at at time zone v_tz)::int end, 0));
        if v_since < c_logout_after then v_res := 'already_in';
        else
          begin
            update public.therapist_days set shift_end_min = v_min where id = v_day.id;
            v_res := 'checked_out';
          exception when others then v_res := 'roster_error';
          end;
        end if;
      end if;
      perform set_config('biometric.applying', 'off', true);
      if v_res in ('checked_in', 'checked_out', 'already_in') then
        insert into public.biometric_day_state (therapist_id, date, last_punch_at)
        values (v_th, v_local::date, p_punched_at)
        on conflict (therapist_id, date) do update
          set last_punch_at = greatest(coalesce(public.biometric_day_state.last_punch_at, excluded.last_punch_at), excluded.last_punch_at);
      end if;
    end if;
  end if;

  update public.biometric_punches set result = v_res, therapist_id = v_th where event_key = p_event_key;
  return v_res;
end $$;

-- the receiver's monitor reports the device state (no personal data, no network details)
create or replace function public.biometric_report_health(p_sn text, p_secret text, p_state text, p_detail jsonb default '{}'::jsonb)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_dev public.biometric_devices;
begin
  v_dev := private.biometric_device(p_sn, p_secret);
  if v_dev.device_sn is null then return 'unauthorized'; end if;
  if p_state not in ('online','unstable','offline','rejected','forwarding_failed','delayed','unknown')
     or length(coalesce(p_detail, '{}'::jsonb)::text) > 2000 then return 'bad_request'; end if;
  insert into public.biometric_device_health (device_sn, tenant_id, branch_id, state, detail, reported_at)
  values (p_sn, v_dev.tenant_id, v_dev.branch_id, p_state, coalesce(p_detail, '{}'::jsonb), now())
  on conflict (device_sn) do update set state = excluded.state, detail = excluded.detail,
     reported_at = excluded.reported_at, tenant_id = excluded.tenant_id, branch_id = excluded.branch_id;
  return 'ok';
end $$;

-- ---------------------------------------------------------------- manager controls (owner / manager of the tenant)
-- staff: the branch of their own tenant (tenant slug ignored); platform admin (no auth.uid()): slug required,
-- because branch codes are only unique within a tenant
create or replace function private.biometric_branch(p_loc_id text, p_tenant_slug text default null)
returns public.branches
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare b public.branches;
begin
  if auth.uid() is null then
    select br.* into b from public.branches br join public.tenants t on t.id = br.tenant_id
     where br.code = p_loc_id and t.slug = p_tenant_slug;
  else
    select * into b from public.branches where code = p_loc_id and tenant_id = private.my_tenant();
  end if;
  if not found then return null; end if;
  if auth.uid() is not null and not private.is_manager(b.tenant_id) then return null; end if;
  return b;
end $$;

create or replace function public.biometric_set_branch(p_loc_id text, p_enabled boolean, p_tenant_slug text default null)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare b public.branches;
begin
  b := private.biometric_branch(p_loc_id, p_tenant_slug);
  if b.id is null then return 'forbidden'; end if;
  insert into public.biometric_settings (branch_id, tenant_id, enabled, enabled_at)
  values (b.id, b.tenant_id, p_enabled, case when p_enabled then now() end)
  on conflict (branch_id) do update set enabled = excluded.enabled, updated_at = now(),
     enabled_at = case when excluded.enabled and not public.biometric_settings.enabled then now()
                       else public.biometric_settings.enabled_at end;
  insert into public.biometric_audit (tenant_id, branch_id, actor, action, detail)
  values (b.tenant_id, b.id, auth.uid(), case when p_enabled then 'branch_enabled' else 'branch_disabled' end, '{}'::jsonb);
  return case when p_enabled then 'enabled' else 'disabled' end;
end $$;

create or replace function public.biometric_link(p_loc_id text, p_pin text, p_therapist_id uuid, p_tenant_slug text default null)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare b public.branches;
begin
  b := private.biometric_branch(p_loc_id, p_tenant_slug);
  if b.id is null then return 'forbidden'; end if;
  if p_pin is null or p_pin !~ '^[A-Za-z0-9]{1,24}$' then return 'bad_pin'; end if;
  if not exists (select 1 from public.therapists where id = p_therapist_id and branch_id = b.id and active) then return 'not_a_therapist'; end if;
  update public.biometric_links set active = false, deactivated_at = now()
   where branch_id = b.id and active and (device_pin = p_pin or therapist_id = p_therapist_id);
  insert into public.biometric_links (tenant_id, branch_id, device_pin, therapist_id) values (b.tenant_id, b.id, p_pin, p_therapist_id);
  insert into public.biometric_audit (tenant_id, branch_id, actor, action, detail)
  values (b.tenant_id, b.id, auth.uid(), 'link', jsonb_build_object('pin', p_pin, 'therapist_id', p_therapist_id));
  return 'linked';
end $$;

create or replace function public.biometric_unlink(p_loc_id text, p_pin text, p_tenant_slug text default null)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare b public.branches; n int;
begin
  b := private.biometric_branch(p_loc_id, p_tenant_slug);
  if b.id is null then return 'forbidden'; end if;
  update public.biometric_links set active = false, deactivated_at = now()
   where branch_id = b.id and device_pin = p_pin and active;
  get diagnostics n = row_count;
  if n = 0 then return 'not_found'; end if;
  insert into public.biometric_audit (tenant_id, branch_id, actor, action, detail)
  values (b.tenant_id, b.id, auth.uid(), 'unlink', jsonb_build_object('pin', p_pin));
  return 'unlinked';
end $$;

-- one call for a management screen: switch, devices + health, mappings, recent punches
create or replace function public.biometric_branch_status(p_loc_id text, p_limit int default 50, p_tenant_slug text default null)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare b public.branches;
begin
  b := private.biometric_branch(p_loc_id, p_tenant_slug);
  if b.id is null then return jsonb_build_object('error', 'forbidden'); end if;
  return jsonb_build_object(
    'enabled', coalesce((select enabled from public.biometric_settings where branch_id = b.id), false),
    'devices', coalesce((select jsonb_agg(jsonb_build_object('label', d.label, 'active', d.active,
                 'provisioned', d.secret_hash is not null, 'state', h.state, 'reported_at', h.reported_at) order by d.label)
               from public.biometric_devices d left join public.biometric_device_health h on h.device_sn = d.device_sn
              where d.branch_id = b.id), '[]'::jsonb),
    'links', coalesce((select jsonb_agg(jsonb_build_object('pin', l.device_pin, 'therapist', th.name) order by l.device_pin)
               from public.biometric_links l join public.therapists th on th.id = l.therapist_id
              where l.branch_id = b.id and l.active), '[]'::jsonb),
    'punches', coalesce((select jsonb_agg(x order by x->>'punched_at' desc) from (
               select jsonb_build_object('punched_at', p.punched_at, 'pin', p.device_pin, 'therapist', th.name, 'result', p.result) x
                 from public.biometric_punches p left join public.therapists th on th.id = p.therapist_id
                where p.branch_id = b.id order by p.punched_at desc limit least(greatest(p_limit, 1), 500)) s), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- platform admin (SQL editor / service role only)
create or replace function public.biometric_register_device(p_sn text, p_tenant_slug text, p_loc_id text, p_label text default '')
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare b public.branches;
begin
  if auth.uid() is not null then return 'forbidden'; end if;
  if p_sn is null or p_sn !~ '^[A-Za-z0-9]{6,32}$' then return 'bad_serial'; end if;
  b := private.biometric_branch(p_loc_id, p_tenant_slug);
  if b.id is null then return 'no_branch'; end if;
  insert into public.biometric_devices (device_sn, tenant_id, branch_id, label)
  values (p_sn, b.tenant_id, b.id, coalesce(p_label, ''))
  on conflict (device_sn) do update set tenant_id = excluded.tenant_id, branch_id = excluded.branch_id,
     label = excluded.label, active = true;
  insert into public.biometric_audit (tenant_id, branch_id, action, detail)
  values (b.tenant_id, b.id, 'device_registered', jsonb_build_object('device', right(p_sn, 6)));
  return 'registered';
end $$;

create or replace function public.biometric_set_device_secret(p_sn text, p_secret_hash text)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare d public.biometric_devices;
begin
  if auth.uid() is not null then return 'forbidden'; end if;
  if p_secret_hash is null or p_secret_hash !~ '^[0-9a-f]{64}$' then return 'bad_hash'; end if;
  update public.biometric_devices set secret_hash = p_secret_hash, paired_at = now() where device_sn = p_sn returning * into d;
  if not found then return 'not_found'; end if;
  insert into public.biometric_audit (tenant_id, branch_id, action, detail)
  values (d.tenant_id, d.branch_id, 'device_secret_set', jsonb_build_object('device', right(p_sn, 6)));
  return 'set';
end $$;

create or replace function public.biometric_retire_device(p_sn text)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare d public.biometric_devices;
begin
  if auth.uid() is not null then return 'forbidden'; end if;
  update public.biometric_devices set active = false, secret_hash = null where device_sn = p_sn returning * into d;
  if not found then return 'not_found'; end if;
  insert into public.biometric_audit (tenant_id, branch_id, action, detail)
  values (d.tenant_id, d.branch_id, 'device_retired', jsonb_build_object('device', right(p_sn, 6)));
  return 'retired';
end $$;

-- ---------------------------------------------------------------- grants
revoke all on function private.biometric_device(text, text) from public;
revoke all on function private.biometric_branch(text, text) from public;
revoke all on function private.biometric_note_manual() from public;
revoke all on function public.biometric_checkin(text, text, text, text, timestamptz) from public;
revoke all on function public.biometric_report_health(text, text, text, jsonb) from public;
revoke all on function public.biometric_set_branch(text, boolean, text) from public;
revoke all on function public.biometric_link(text, text, uuid, text) from public;
revoke all on function public.biometric_unlink(text, text, text) from public;
revoke all on function public.biometric_branch_status(text, int, text) from public;
revoke all on function public.biometric_register_device(text, text, text, text) from public;
revoke all on function public.biometric_set_device_secret(text, text) from public;
revoke all on function public.biometric_retire_device(text) from public;
grant execute on function public.biometric_checkin(text, text, text, text, timestamptz) to anon;
grant execute on function public.biometric_report_health(text, text, text, jsonb) to anon;
grant execute on function public.biometric_set_branch(text, boolean, text) to authenticated;
grant execute on function public.biometric_link(text, text, uuid, text) to authenticated;
grant execute on function public.biometric_unlink(text, text, text) to authenticated;
grant execute on function public.biometric_branch_status(text, int, text) to authenticated;
grant execute on function public.biometric_register_device(text, text, text, text) to service_role;
grant execute on function public.biometric_set_device_secret(text, text) to service_role;
grant execute on function public.biometric_retire_device(text) to service_role;

-- live console: roster changes are pushed to signed-in staff (existing RLS on therapist_days applies)
do $$ begin
  alter publication supabase_realtime add table public.therapist_days;
exception when duplicate_object or undefined_object then null; end $$;
