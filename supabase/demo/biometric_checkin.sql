-- ======================================================================
-- supabase/demo/biometric_checkin.sql            DEMO DATABASE ONLY
--
-- Fingerprint check-in for therapists, fed by the cognitiveadms receiver.
-- Deliberately NOT in supabase/migrations/: it must never be run on the
-- La Bella or Thalasso databases. Run after all migrations + seed_demo.sql.
-- Idempotent: safe to re-run.
--
-- Rules (agreed 10 Dec 2026):
--  * the receiver authenticates with a per-device secret whose sha256 is provisioned here in advance
--    (no pairing on first contact)
--  * a scan only logs a therapist IN (sets today's arrival_min = scan minute);
--    rotation then follows the existing arrival_min / seq rules unchanged
--  * logout stays manual (End Shift); a scan after End Shift changes nothing. This follows the console's
--    existing manual rule: after End Shift only a manager's "Reopen shift" makes a therapist available
--    again (it clears shift_end_min and keeps the original arrival / rotation position)
--  * repeated scans never move the arrival time or rotation position
--  * scans from another day, or from before the branch was enabled, change nothing
--  * on-leave therapists are not touched; no late-arrival rules
--  * managers are not linked (links point at therapists only)
--  * the branch switch is OFF unless set on; no fingerprint data ever reaches here
-- ======================================================================

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.biometric_settings (
  branch_id  uuid primary key references public.branches(id) on delete cascade,
  enabled    boolean not null default false,
  enabled_at timestamptz                                    -- punches before this never activate anyone
);

create table if not exists public.biometric_devices (
  device_sn   text primary key check (device_sn ~ '^[A-Za-z0-9]{6,32}$'),
  branch_id   uuid not null references public.branches(id) on delete cascade,
  secret_hash text check (secret_hash ~ '^[0-9a-f]{64}$'), -- sha256 of the receiver's per-device secret, provisioned
  paired_at   timestamptz                                   -- by an admin in advance; null = every request refused
);

create table if not exists public.biometric_links (
  device_sn    text not null references public.biometric_devices(device_sn) on delete cascade,
  device_pin   text not null check (device_pin ~ '^[A-Za-z0-9]{1,24}$'),
  therapist_id uuid not null references public.therapists(id) on delete cascade,
  primary key (device_sn, device_pin)
);

create table if not exists public.biometric_punches (
  event_key    text primary key check (length(event_key) between 16 and 64),
  device_sn    text not null,
  device_pin   text not null,
  punched_at   timestamptz not null,
  received_at  timestamptz not null default now(),
  therapist_id uuid,
  result       text not null default 'received'
);

-- no direct access for browsers: only the functions below touch these tables
alter table public.biometric_settings enable row level security;
alter table public.biometric_devices  enable row level security;
alter table public.biometric_links    enable row level security;
alter table public.biometric_punches  enable row level security;
revoke all on public.biometric_settings, public.biometric_devices, public.biometric_links, public.biometric_punches from anon, authenticated;

-- ----------------------------------------------------------------------
-- Called by the receiver (anon key + per-device secret). Returns a result code.
create or replace function public.biometric_checkin(
  p_sn text, p_secret text, p_event_key text, p_pin text, p_punched_at timestamptz)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_dev   public.biometric_devices;
  v_set   public.biometric_settings;
  v_br    public.branches;
  v_tz    text;
  v_th    uuid;
  v_local timestamp;
  v_min   int;
  v_day   public.therapist_days;
  v_res   text;
  v_hash  text;
begin
  if p_secret is null or length(p_secret) < 32 then return 'unauthorized'; end if;
  v_hash := encode(extensions.digest(p_secret, 'sha256'), 'hex');

  select * into v_dev from public.biometric_devices where device_sn = p_sn;
  -- no trust on first use: the hash must have been provisioned in advance
  if not found or v_dev.secret_hash is null or v_dev.secret_hash <> v_hash then return 'unauthorized'; end if;

  if p_event_key is null or length(p_event_key) not between 16 and 64 or p_punched_at is null
     or p_pin !~ '^[A-Za-z0-9]{1,24}$' then return 'bad_request'; end if;

  insert into public.biometric_punches (event_key, device_sn, device_pin, punched_at)
  values (p_event_key, p_sn, p_pin, p_punched_at) on conflict (event_key) do nothing;
  if not found then return 'duplicate'; end if;

  select * into v_br from public.branches where id = v_dev.branch_id;
  select t.timezone into v_tz from public.tenants t where t.id = v_br.tenant_id;
  select * into v_set from public.biometric_settings where branch_id = v_dev.branch_id;
  v_local := p_punched_at at time zone coalesce(v_tz, 'Asia/Kolkata');
  v_min   := extract(hour from v_local)::int * 60 + extract(minute from v_local)::int;

  select l.therapist_id into v_th from public.biometric_links l
   join public.therapists th on th.id = l.therapist_id and th.branch_id = v_dev.branch_id and th.active
   where l.device_sn = p_sn and l.device_pin = p_pin;

  if v_set.enabled is not true then v_res := 'disabled';
  elsif p_punched_at < v_set.enabled_at then v_res := 'before_enabled';
  elsif v_th is null then v_res := 'unmapped';
  elsif v_local::date <> (now() at time zone coalesce(v_tz, 'Asia/Kolkata'))::date then v_res := 'not_today';
  elsif p_punched_at > now() + interval '10 minutes' then v_res := 'future';
  else
    select * into v_day from public.therapist_days where therapist_id = v_th and date = v_local::date for update;
    if not found then
      insert into public.therapist_days (tenant_id, loc_id, therapist_id, date, arrival_min, shift_end_min)
      values (v_br.tenant_id, v_br.code, v_th, v_local::date, v_min, null);
      v_res := 'checked_in';
    elsif v_day.on_leave then v_res := 'on_leave';
    elsif v_day.shift_end_min is not null then v_res := 'logged_out';       -- manual Reopen only
    elsif v_day.arrival_min is not null and v_min - v_day.arrival_min < 25 then
      v_res := 'already_in';                                                 -- keep time and rotation
    elsif v_day.arrival_min is not null then
      -- a scan 25+ minutes after login ends the shift at the scan minute, like End Shift
      update public.therapist_days set shift_end_min = v_min where id = v_day.id;
      v_res := 'checked_out';
    else
      update public.therapist_days set arrival_min = v_min where id = v_day.id;
      v_res := 'checked_in';
    end if;
  end if;

  update public.biometric_punches set result = v_res, therapist_id = v_th where event_key = p_event_key;
  return v_res;
end;
$$;
revoke all on function public.biometric_checkin(text, text, text, text, timestamptz) from public;
grant execute on function public.biometric_checkin(text, text, text, text, timestamptz) to anon;

-- ----------------------------------------------------------------------
-- Branch switch (owner / manager of that tenant, or the SQL editor).
create or replace function public.biometric_set_branch(p_loc_id text, p_enabled boolean)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_br public.branches;
begin
  select b.* into v_br from public.branches b where b.code = p_loc_id
     and (auth.uid() is null or b.tenant_id = private.my_tenant());
  if not found then return 'not_found'; end if;
  if auth.uid() is not null and not private.is_manager(v_br.tenant_id) then return 'forbidden'; end if;
  insert into public.biometric_settings (branch_id, enabled, enabled_at)
  values (v_br.id, p_enabled, case when p_enabled then now() end)
  on conflict (branch_id) do update set enabled = excluded.enabled,
     enabled_at = case when excluded.enabled and not public.biometric_settings.enabled then now()
                       else public.biometric_settings.enabled_at end;
  return case when p_enabled then 'enabled' else 'disabled' end;
end;
$$;
revoke all on function public.biometric_set_branch(text, boolean) from public;
grant execute on function public.biometric_set_branch(text, boolean) to authenticated;

-- ----------------------------------------------------------------------
-- Live console: roster changes are pushed to signed-in staff (RLS still applies).
do $$ begin
  alter publication supabase_realtime add table public.therapist_days;
exception when duplicate_object then null; end $$;

-- ----------------------------------------------------------------------
-- Synthetic pilot set-up: South Extension, two test therapists, pilot machine.
do $$
declare v_tid uuid; v_bse uuid; v_a uuid; v_b uuid;
begin
  select id into v_tid from public.tenants where slug = 'demo';
  select id into v_bse from public.branches where tenant_id = v_tid and code = 'south_ext';
  if v_bse is null then raise exception 'Run seed_demo.sql first'; end if;

  insert into public.therapists (tenant_id, branch_id, loc_id, name, active)
  values (v_tid, v_bse, 'south_ext', 'ABTest', true) on conflict do nothing;
  insert into public.therapists (tenant_id, branch_id, loc_id, name, active)
  values (v_tid, v_bse, 'south_ext', 'Abd', true) on conflict do nothing;
  select id into v_a from public.therapists where branch_id = v_bse and lower(name) = 'abtest';
  select id into v_b from public.therapists where branch_id = v_bse and lower(name) = 'abd';

  insert into public.biometric_devices (device_sn, branch_id) values ('GED7262401464', v_bse)
  on conflict (device_sn) do update set branch_id = excluded.branch_id;
  insert into public.biometric_links values ('GED7262401464', '9001', v_a), ('GED7262401464', '9002', v_b)
  on conflict (device_sn, device_pin) do update set therapist_id = excluded.therapist_id;

  -- both start logged out today
  delete from public.therapist_days where therapist_id in (v_a, v_b) and date = (now() at time zone 'Asia/Kolkata')::date;
end $$;

-- Enable the demo branch (records enabled_at = now: earlier punches can never activate anyone).
select public.biometric_set_branch('south_ext', true);
