-- ======================================================================
-- supabase/tests/biometric_attendance_test.sql      ISOLATED / TEST DATABASES ONLY
-- Integration test for supabase/migrations/20261211000100_biometric_attendance.sql.
-- Self-contained: creates a synthetic tenant, branch, therapists and a made-up device serial inside
-- ONE block that ends with an exception, so every change is rolled back. Never uses a real serial.
--   Pass:  ERROR  ALL <n> BIOMETRIC ATTENDANCE CHECKS PASSED (all changes rolled back)
--   Fail:  ERROR  FAIL <n>: <what>
-- ======================================================================
do $$
declare
  SN    text := 'ZZTEST000001';                -- synthetic serial (never a real machine)
  S     text := repeat('c3', 32);              -- synthetic device secret
  t_now timestamptz := now();
  tz    text := 'Asia/Kolkata';
  today date := (now() at time zone 'Asia/Kolkata')::date;
  m_now int  := extract(hour from now() at time zone 'Asia/Kolkata')::int * 60 + extract(minute from now() at time zone 'Asia/Kolkata')::int;
  v_tid uuid; v_menu uuid; v_br uuid; a uuid; b uuid; c uuid; d uuid; e uuid; mgr_like uuid;
  r text; n int; k int := 0; ok boolean; j jsonb;
  day public.therapist_days; day2 public.therapist_days;
begin
  if m_now < 40 then raise exception 'SKIPPED: run the test after 00:40 local time (it moves times back by up to 30 minutes)'; end if;

  -- ---------- synthetic tenant / branch / therapists
  insert into public.tenants (slug, name, ref_prefix) values ('zz-bio-test', 'Biometric Test Tenant', 'ZZ-') returning id into v_tid;
  insert into public.menus (tenant_id, code, name) values (v_tid, 'std', 'Test menu') returning id into v_menu;
  insert into public.branches (tenant_id, code, name, short_name, city, address, phone, rooms, open_min, close_min, menu_id)
  values (v_tid, 'tb1', 'Test Branch', 'Test', 'Test', 'Test', '910000000000', 4, 0, 1439, v_menu) returning id into v_br;
  insert into public.therapists (tenant_id, branch_id, loc_id, name, active) values (v_tid, v_br, 'tb1', 'Test A', true) returning id into a;
  insert into public.therapists (tenant_id, branch_id, loc_id, name, active) values (v_tid, v_br, 'tb1', 'Test B', true) returning id into b;
  insert into public.therapists (tenant_id, branch_id, loc_id, name, active) values (v_tid, v_br, 'tb1', 'Test C', true) returning id into c;
  insert into public.therapists (tenant_id, branch_id, loc_id, name, active) values (v_tid, v_br, 'tb1', 'Test D', true) returning id into d;
  insert into public.therapists (tenant_id, branch_id, loc_id, name, active) values (v_tid, v_br, 'tb1', 'Test E', true) returning id into e;

  -- 1 unknown device and registered-but-unprovisioned device are refused (no trust on first use)
  if public.biometric_checkin(SN, S, 'k01-unknown-0000001', '1', t_now) <> 'unauthorized' then raise exception 'FAIL 1: unknown device accepted'; end if;
  if public.biometric_register_device(SN, 'zz-bio-test', 'tb1', 'Test machine') <> 'registered' then raise exception 'FAIL 1: register'; end if;
  if public.biometric_register_device(SN, 'no-such-tenant', 'tb1') <> 'no_branch' then raise exception 'FAIL 1: register needs the right tenant'; end if;
  r := public.biometric_checkin(SN, S, 'k01-unprov-0000001', '1', t_now);
  if r <> 'unauthorized'
     or (select secret_hash from public.biometric_devices where device_sn = SN) is not null then raise exception 'FAIL 1: unprovisioned device paired itself'; end if;
  k := k + 1;

  -- 2 weak or wrong secret refused; provisioning by hash only
  if public.biometric_set_device_secret(SN, 'not-a-hash') <> 'bad_hash' then raise exception 'FAIL 2: bad hash accepted'; end if;
  if public.biometric_set_device_secret(SN, encode(extensions.digest(S, 'sha256'), 'hex')) <> 'set' then raise exception 'FAIL 2: provision'; end if;
  r := public.biometric_checkin(SN, 'short', 'k02-weak-00000001', '1', t_now);
  if r <> 'unauthorized'
     or public.biometric_checkin(SN, repeat('d4', 32), 'k02-wrong-0000001', '1', t_now) <> 'unauthorized' then raise exception 'FAIL 2: weak/wrong secret'; end if;
  k := k + 1;

  -- 3 disabled by default: punch stored for audit, nobody activated
  perform public.biometric_link('tb1', '1', a, 'zz-bio-test');
  r := public.biometric_checkin(SN, S, 'k03-disabled-00001', '1', t_now);
  if r <> 'disabled'
     or exists (select 1 from public.therapist_days where therapist_id = a and date = today) then raise exception 'FAIL 3: disabled branch changed the roster'; end if;
  k := k + 1;

  -- 4 punches scanned before the branch was switched on never activate anyone
  if public.biometric_set_branch('tb1', true, 'zz-bio-test') <> 'enabled' then raise exception 'FAIL 4: enable'; end if;
  if public.biometric_checkin(SN, S, 'k04-before-000001', '1', t_now - interval '1 minute') <> 'before_enabled' then raise exception 'FAIL 4: before_enabled'; end if;
  update public.biometric_settings set enabled_at = t_now - interval '2 days' where branch_id = v_br;
  k := k + 1;

  -- 5 unknown staff ID: stored, unmapped
  if public.biometric_checkin(SN, S, 'k05-unmapped-0001', '777', t_now) <> 'unmapped' then raise exception 'FAIL 5: unmapped'; end if;
  k := k + 1;

  -- 6 first scan logs in at the scan minute
  r := public.biometric_checkin(SN, S, 'k06-first-0000001', '1', t_now);
  select * into day from public.therapist_days where therapist_id = a and date = today;
  if r <> 'checked_in' or day.arrival_min <> m_now or day.shift_end_min is not null then raise exception 'FAIL 6: first scan gave % arrival %', r, day.arrival_min; end if;
  k := k + 1;

  -- 7 same event again = duplicate (idempotent), nothing changes
  if public.biometric_checkin(SN, S, 'k06-first-0000001', '1', t_now) <> 'duplicate' then raise exception 'FAIL 7: duplicate'; end if;
  k := k + 1;

  -- 8 a scan < 10 minutes after login is ignored (arrival and rotation kept)
  r := public.biometric_checkin(SN, S, 'k08-again-0000001', '1', t_now);
  select * into day2 from public.therapist_days where id = day.id;
  if r <> 'already_in' or day2.arrival_min <> day.arrival_min or day2.seq <> day.seq or day2.shift_end_min is not null then raise exception 'FAIL 8: % ', r; end if;
  k := k + 1;

  -- 9 a scan >= 10 minutes after login logs out at the scan minute (move the login back 12 minutes, as a scan would have)
  perform set_config('biometric.applying', 'on', true);
  update public.therapist_days set arrival_min = m_now - 12 where id = day.id;
  update public.biometric_day_state set last_punch_at = t_now - interval '12 minutes' where therapist_id = a and date = today;
  perform set_config('biometric.applying', 'off', true);
  r := public.biometric_checkin(SN, S, 'k09-logout-000001', '1', t_now);
  select * into day2 from public.therapist_days where id = day.id;
  if r <> 'checked_out' or day2.shift_end_min <> m_now or day2.arrival_min <> m_now - 12 or day2.seq <> day.seq then raise exception 'FAIL 9: % end %', r, day2.shift_end_min; end if;
  k := k + 1;

  -- 10 after logout a scan changes nothing (only a manager's Reopen reactivates)
  r := public.biometric_checkin(SN, S, 'k10-afterout-0001', '1', t_now);
  if r <> 'logged_out'
     or (select shift_end_min from public.therapist_days where id = day.id) is null then raise exception 'FAIL 10: scan after logout reactivated'; end if;
  k := k + 1;

  -- 11 manager Reopen (manual change, as the console does it); the 10 minutes restart from the Reopen
  update public.therapist_days set shift_end_min = null where id = day.id;            -- console thReopen
  r := public.biometric_checkin(SN, S, 'k11-reopen-000001', '1', t_now);
  if r <> 'already_in' or (select shift_end_min from public.therapist_days where id = day.id) is not null then raise exception 'FAIL 11: scan right after Reopen gave %', r; end if;
  k := k + 1;

  -- 12 a punch that arrives more than 15 minutes late is held for review, nothing changes
  perform public.biometric_link('tb1', '2', b, 'zz-bio-test');
  r := public.biometric_checkin(SN, S, 'k12-late-00000001', '2', t_now - interval '20 minutes');
  if r <> 'held_late'
     or exists (select 1 from public.therapist_days where therapist_id = b and date = today) then raise exception 'FAIL 12: late punch changed the roster'; end if;
  k := k + 1;

  -- 13 out of order: a punch older than one already applied is held
  if public.biometric_checkin(SN, S, 'k13-b-now-0000001', '2', t_now) <> 'checked_in' then raise exception 'FAIL 13: B login'; end if;
  if public.biometric_checkin(SN, S, 'k13-b-older-000001', '2', t_now - interval '2 minutes') <> 'out_of_order' then raise exception 'FAIL 13: out of order'; end if;
  k := k + 1;

  -- 14 a manual change wins over an older punch (manual login while the machine was offline)
  perform public.biometric_link('tb1', '3', c, 'zz-bio-test');
  insert into public.therapist_days (tenant_id, loc_id, therapist_id, date, arrival_min) values (v_tid, 'tb1', c, today, m_now);  -- manual login now
  r := public.biometric_checkin(SN, S, 'k14-c-older-000001', '3', t_now - interval '3 minutes');
  if r <> 'superseded'
     or (select arrival_min from public.therapist_days where therapist_id = c and date = today) <> m_now then raise exception 'FAIL 14: older punch overrode a manual login'; end if;
  k := k + 1;

  -- 15 other day, future, on leave
  perform public.biometric_link('tb1', '4', d, 'zz-bio-test');
  if public.biometric_checkin(SN, S, 'k15-yday-00000001', '4', t_now - interval '1 day') <> 'not_today' then raise exception 'FAIL 15: yesterday'; end if;
  if public.biometric_checkin(SN, S, 'k15-future-000001', '4', t_now + interval '30 minutes') <> 'future' then raise exception 'FAIL 15: future'; end if;
  perform set_config('biometric.applying', 'on', true);
  insert into public.therapist_days (tenant_id, loc_id, therapist_id, date, arrival_min, on_leave) values (v_tid, 'tb1', d, today, null, true);
  perform set_config('biometric.applying', 'off', true);
  if public.biometric_checkin(SN, S, 'k15-leave-0000001', '4', t_now) <> 'on_leave' then raise exception 'FAIL 15: on leave'; end if;
  k := k + 1;

  -- 16 a rolled-over blank roster row (arrival empty) is filled by the scan
  perform public.biometric_link('tb1', '5', e, 'zz-bio-test');
  insert into public.therapist_days (tenant_id, loc_id, therapist_id, date, arrival_min) values (v_tid, 'tb1', e, today, null);  -- rollover
  r := public.biometric_checkin(SN, S, 'k16-rollover-00001', '5', t_now);
  if r <> 'checked_in'
     or (select arrival_min from public.therapist_days where therapist_id = e and date = today) <> m_now then raise exception 'FAIL 16: blank row not filled'; end if;
  k := k + 1;

  -- 17 mapping deactivation and reassignment
  if public.biometric_unlink('tb1', '5', 'zz-bio-test') <> 'unlinked' then raise exception 'FAIL 17: unlink'; end if;
  if public.biometric_checkin(SN, S, 'k17-unlinked-00001', '5', t_now) <> 'unmapped' then raise exception 'FAIL 17: deactivated mapping still used'; end if;
  r := public.biometric_link('tb1', '6', a, 'zz-bio-test');
  if r <> 'linked'
     or (select count(*) from public.biometric_links where branch_id = v_br and therapist_id = a and active) <> 1
     or (select device_pin from public.biometric_links where branch_id = v_br and therapist_id = a and active) <> '6' then raise exception 'FAIL 17: relink'; end if;
  if public.biometric_link('tb1', '9', gen_random_uuid(), 'zz-bio-test') <> 'not_a_therapist' then raise exception 'FAIL 17: foreign therapist linked'; end if;
  k := k + 1;

  -- 18 branch switched off: punches stored, nothing changes
  perform public.biometric_set_branch('tb1', false, 'zz-bio-test');
  if public.biometric_checkin(SN, S, 'k18-off-000000001', '2', t_now) <> 'disabled' then raise exception 'FAIL 18: disabled'; end if;
  perform public.biometric_set_branch('tb1', true, 'zz-bio-test');
  if (select enabled_at from public.biometric_settings where branch_id = v_br) < t_now then raise exception 'FAIL 18: re-enable must reset enabled_at'; end if;
  k := k + 1;

  -- 19 audit history: every punch stored once with its result; configuration changes recorded
  select count(*) into n from public.biometric_punches where device_sn = SN;
  if n <> 18 then raise exception 'FAIL 19: expected 18 stored punches, got %', n; end if;
  if exists (select 1 from public.biometric_punches where device_sn = SN and result = 'received') then raise exception 'FAIL 19: punch without result'; end if;
  if (select count(*) from public.biometric_audit where tenant_id = v_tid) < 9 then raise exception 'FAIL 19: audit rows missing'; end if;
  k := k + 1;

  -- 20 device health report: only with the device secret; staff-scoped read
  if public.biometric_report_health(SN, S, 'online', '{"heartbeat_s":30}') <> 'ok'
     or public.biometric_report_health(SN, repeat('d4', 32), 'online') <> 'unauthorized'
     or public.biometric_report_health(SN, S, 'bogus') <> 'bad_request' then raise exception 'FAIL 20: health report'; end if;
  k := k + 1;

  -- 21 browsers: anon cannot read any biometric table; a signed-in non-staff user gets 'forbidden' and sees no health rows
  ok := false;
  begin set local role anon; perform 1 from public.biometric_punches limit 1;
  exception when insufficient_privilege then ok := true; end;
  reset role;
  if not ok then raise exception 'FAIL 21: anon can read punches'; end if;
  mgr_like := gen_random_uuid();
  perform set_config('request.jwt.claims', json_build_object('sub', mgr_like, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := public.biometric_set_branch('tb1', false);
  select count(*) into n from public.biometric_device_health;
  j := public.biometric_branch_status('tb1');
  ok := false;
  begin perform 1 from public.biometric_links limit 1; exception when insufficient_privilege then ok := true; end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  if r <> 'forbidden' or n <> 0 or j->>'error' <> 'forbidden' or not ok then raise exception 'FAIL 21: non-staff access (% % % %)', r, n, j, ok; end if;
  if public.biometric_register_device('ZZTEST000002', 'zz-bio-test', 'tb1') <> 'registered' then raise exception 'FAIL 21: admin register'; end if;
  k := k + 1;

  -- 22 manual roster writes still work (trigger never blocks) and are noted as manual
  update public.therapist_days set arrival_min = m_now - 1 where therapist_id = b and date = today;
  if (select last_manual_at from public.biometric_day_state where therapist_id = b and date = today) is null then raise exception 'FAIL 22: manual change not noted'; end if;
  k := k + 1;

  raise exception 'ALL % BIOMETRIC ATTENDANCE CHECKS PASSED (all changes rolled back)', k;
end $$;
