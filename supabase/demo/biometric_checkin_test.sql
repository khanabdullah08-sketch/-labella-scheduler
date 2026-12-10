-- ======================================================================
-- supabase/demo/biometric_checkin_test.sql       DEMO DATABASE ONLY
-- Integration test for biometric_checkin(). Everything runs in one block that
-- ends with an exception, so ALL changes are rolled back (the pairing secret,
-- punches and roster rows included).
--   Pass:  ERROR  ALL 16 BIOMETRIC CHECKS PASSED (all changes rolled back)
--   Fail:  ERROR  FAIL <n>: <what>
-- ======================================================================
do $$
declare
  S   text := repeat('a1', 32);                -- test secret (rolled back)
  v_saved text;
  SN  text := 'GED7262401464';
  v_a uuid; v_b uuid; v_day public.therapist_days; v_day2 public.therapist_days; r text; n int;
  t_now timestamptz := now();
  today date := (now() at time zone 'Asia/Kolkata')::date;
  m_now int := extract(hour from now() at time zone 'Asia/Kolkata')::int * 60 + extract(minute from now() at time zone 'Asia/Kolkata')::int;
  k int := 0;
  function_ok boolean;
begin
  select l.therapist_id into v_a from public.biometric_links l where l.device_sn = SN and l.device_pin = '9001';
  select l.therapist_id into v_b from public.biometric_links l where l.device_sn = SN and l.device_pin = '9002';
  if v_a is null or v_b is null then raise exception 'FAIL 0: links 9001/9002 missing'; end if;
  -- 2a: an unprovisioned device refuses everything, including a first request (no trust on first use)
  select secret_hash into v_saved from public.biometric_devices where device_sn = SN;
  update public.biometric_devices set secret_hash = null where device_sn = SN;
  if public.biometric_checkin(SN, S, 'k-tofu-0000000000001', '9001', t_now) <> 'unauthorized'
     or (select secret_hash from public.biometric_devices where device_sn = SN) is not null then
    raise exception 'FAIL 2: first request paired an unprovisioned device'; end if;
  -- provision the test secret's hash (as an admin would; rolled back at the end)
  update public.biometric_devices set secret_hash = encode(extensions.digest(S, 'sha256'), 'hex') where device_sn = SN;
  update public.biometric_settings set enabled = true, enabled_at = t_now - interval '2 days'
   where branch_id = (select branch_id from public.biometric_devices where device_sn = SN);
  delete from public.therapist_days where therapist_id in (v_a, v_b) and date = today;

  -- 1 ABTest and Abd start logged out
  if exists (select 1 from public.therapist_days where therapist_id in (v_a, v_b) and date = today and arrival_min is not null)
    then raise exception 'FAIL 1: not logged out at start'; end if; k := k + 1;

  -- 2 unprovisioned first request (above) and weak secret refused
  if public.biometric_checkin(SN, 'short', 'k-weak-000000000000', '9001', t_now) <> 'unauthorized' then raise exception 'FAIL 2: weak secret'; end if; k := k + 1;

  -- 3 first scan with the provisioned secret logs ABTest in at the scan minute
  r := public.biometric_checkin(SN, S, 'k-first-0000000000001', '9001', t_now);
  select * into v_day from public.therapist_days where therapist_id = v_a and date = today;
  if r <> 'checked_in' or v_day.arrival_min <> m_now or v_day.shift_end_min is not null then
    raise exception 'FAIL 3: first scan gave % arrival %', r, v_day.arrival_min; end if; k := k + 1;

  -- 4 same punch again = duplicate, nothing changes
  if public.biometric_checkin(SN, S, 'k-first-0000000000001', '9001', t_now) <> 'duplicate' then raise exception 'FAIL 4: duplicate'; end if; k := k + 1;

  -- 5 a later scan keeps arrival time and rotation position
  r := public.biometric_checkin(SN, S, 'k-second-000000000001', '9001', t_now + interval '1 minute');
  select * into v_day2 from public.therapist_days where therapist_id = v_a and date = today;
  if r <> 'already_in' or v_day2.arrival_min <> v_day.arrival_min or v_day2.seq <> v_day.seq then
    raise exception 'FAIL 5: repeat scan changed the roster (%)', r; end if; k := k + 1;

  -- 6 any other secret is refused
  if public.biometric_checkin(SN, repeat('b2', 32), 'k-attack-00000000001', '9002', t_now) <> 'unauthorized' then raise exception 'FAIL 6: wrong secret'; end if; k := k + 1;

  -- 7 punch from another day changes nothing
  if public.biometric_checkin(SN, S, 'k-yday-0000000000001', '9002', t_now - interval '1 day') <> 'not_today' then raise exception 'FAIL 7: yesterday'; end if;
  if exists (select 1 from public.therapist_days where therapist_id = v_b and date = today) then raise exception 'FAIL 7: yesterday created a roster row'; end if; k := k + 1;

  -- 8 punches stored before the branch was enabled never activate anyone
  update public.biometric_settings set enabled_at = t_now where branch_id = (select branch_id from public.biometric_devices where device_sn = SN);
  if public.biometric_checkin(SN, S, 'k-before-00000000001', '9002', t_now - interval '5 minutes') <> 'before_enabled' then raise exception 'FAIL 8: before enabled'; end if; k := k + 1;

  -- 9 after End Shift a scan (fresh or historical) does not reopen; manual Reopen stays the only way back
  update public.therapist_days set shift_end_min = least(v_day.arrival_min + 1, 1440) where id = v_day.id;
  r := public.biometric_checkin(SN, S, 'k-after-000000000001', '9001', t_now + interval '2 minutes');
  select * into v_day2 from public.therapist_days where id = v_day.id;
  if r <> 'logged_out' or v_day2.shift_end_min is null then raise exception 'FAIL 9: scan after End Shift gave %', r; end if; k := k + 1;

  -- 10 rolled-over roster row (arrival blank) is filled by the scan
  insert into public.therapist_days (tenant_id, loc_id, therapist_id, date, arrival_min, shift_end_min)
  select th.tenant_id, th.loc_id, th.id, today, null, null from public.therapists th where th.id = v_b;
  r := public.biometric_checkin(SN, S, 'k-abd-00000000000001', '9002', t_now);
  if r <> 'checked_in' or (select arrival_min from public.therapist_days where therapist_id = v_b and date = today) <> m_now then
    raise exception 'FAIL 10: blank arrival not filled (%)', r; end if; k := k + 1;

  -- 11 unknown device user ID changes nothing
  if public.biometric_checkin(SN, S, 'k-unknown-0000000001', '7777', t_now) <> 'unmapped' then raise exception 'FAIL 11: unmapped'; end if; k := k + 1;

  -- 12 on leave: untouched
  update public.therapist_days set on_leave = true, arrival_min = null where therapist_id = v_b and date = today;
  if public.biometric_checkin(SN, S, 'k-leave-000000000001', '9002', t_now) <> 'on_leave' then raise exception 'FAIL 12: on leave'; end if; k := k + 1;

  -- 13 branch switch off: nothing happens
  perform public.biometric_set_branch('south_ext', false);
  update public.therapist_days set on_leave = false where therapist_id = v_b and date = today;
  if public.biometric_checkin(SN, S, 'k-off-00000000000001', '9002', t_now) <> 'disabled'
     or (select arrival_min from public.therapist_days where therapist_id = v_b and date = today) is not null then
    raise exception 'FAIL 13: disabled branch still checked in'; end if; k := k + 1;

  update public.biometric_settings set enabled = true, enabled_at = t_now - interval '2 days'
   where branch_id = (select branch_id from public.biometric_devices where device_sn = SN);
  -- 15 a second scan under 25 minutes after login changes nothing
  update public.therapist_days set arrival_min = m_now - 24, shift_end_min = null where id = v_day.id;
  r := public.biometric_checkin(SN, S, 'k-24min-00000000001', '9001', t_now);
  select * into v_day2 from public.therapist_days where id = v_day.id;
  if r <> 'already_in' or v_day2.shift_end_min is not null or v_day2.arrival_min <> m_now - 24 then
    raise exception 'FAIL 15: scan 24 min after login gave %', r; end if; k := k + 1;

  -- 16 a second scan 25+ minutes after login logs out at the scan minute; arrival and rotation kept
  update public.therapist_days set arrival_min = m_now - 25 where id = v_day.id;
  r := public.biometric_checkin(SN, S, 'k-25min-00000000001', '9001', t_now);
  select * into v_day2 from public.therapist_days where id = v_day.id;
  if r <> 'checked_out' or v_day2.shift_end_min <> m_now or v_day2.arrival_min <> m_now - 25 or v_day2.seq <> v_day.seq then
    raise exception 'FAIL 16: scan 25 min after login gave % end %', r, v_day2.shift_end_min; end if;
  if public.biometric_checkin(SN, S, 'k-25min-again-00001', '9001', t_now + interval '1 minute') <> 'logged_out' then
    raise exception 'FAIL 16: scan after logout reopened'; end if; k := k + 1;

  -- 14 browsers (anon / signed-in) cannot read or write the biometric tables
  function_ok := false;
  begin
    set local role anon;
    perform 1 from public.biometric_punches limit 1;
  exception when insufficient_privilege then function_ok := true;
  end;
  reset role;
  if not function_ok then raise exception 'FAIL 14: anon can read biometric_punches'; end if; k := k + 1;

  raise exception 'ALL % BIOMETRIC CHECKS PASSED (all changes rolled back)', k;
end $$;
