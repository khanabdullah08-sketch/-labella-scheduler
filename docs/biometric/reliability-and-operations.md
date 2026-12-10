# Fingerprint attendance — reliability, monitoring and remote management

Status (10 Dec 2026): development complete for the pilot; **production activation is NOT approved**. Everything below
runs only against the isolated demo database. Public repository: no secrets, serials, staff data or branch network
details here (private notes live outside git).

## 1. Approved attendance rules (fixed — do not change)
1. First scan of the day logs the therapist in (arrival = scan minute).
2. Further scans less than 10 minutes after login are ignored (`already_in`).
3. A scan 10 or more minutes after login logs the therapist out (`checked_out`), even with sessions still booked.
   Bookings are never cancelled or reassigned automatically.
4. After logout, scans do nothing (`logged_out`); only a manager's Reopen brings the therapist back.
5. No late-arrival tracking. Rotation and booking logic unchanged. Manual login / logout stays available.
6. Managers are not linked to the machine (manager biometrics deferred).

Implemented in `public.biometric_checkin` (`supabase/migrations/20261211000100_biometric_attendance.sql`), constants
`c_logout_after = 10` and `c_late_limit = 15 minutes`.

## 2. Production preparation (migration ready, not applied to any client database)
| Piece | Where |
|---|---|
| Branch switch, **off by default**, `enabled_at` (older punches never act) | `biometric_settings`, `biometric_set_branch` |
| Device registration (platform admin / service role only, no trust on first use) | `biometric_devices`, `biometric_register_device`, `biometric_set_device_secret`, `biometric_retire_device` |
| Therapist mapping, per-mapping activate / deactivate | `biometric_links`, `biometric_link`, `biometric_unlink` |
| Every punch and its result (attendance audit) | `biometric_punches` |
| Admin action audit | `biometric_audit` |
| Machine state for the console chip | `biometric_device_health`, `biometric_report_health` |
| Manager view | `biometric_branch_status` |
| Rollback | `supabase/rollback/20261211000100_biometric_attendance_down.sql` (export punches first; non-destructive alternative: switch every branch off) |
| Isolated test (22 checks, synthetic tenant, everything rolled back) | `supabase/tests/biometric_attendance_test.sql` |

Tested on the isolated demo database: apply → 22/22 → rollback (no objects left, roster rows untouched) → re-apply → 22/22.

## 3. Network reliability audit (K40 Pro, firmware 8.0.4.3, push 2.4.1)
| Question | Finding |
|---|---|
| Heartbeat | `GET /iclock/getrequest` every **60–70 s** (measured average 69 s); the machine honours `Delay=60` from the receiver. |
| Punch delivery | Real time (`Realtime=1`): scan → receiver → database ≈ 11 s. |
| Reconnection / retry | On any non-OK answer or network error the machine retries after `ErrorDelay=60` s. It keeps every punch in its own log (capacity in the 100k range) and resends unacknowledged ones. |
| Offline uploads | After an outage the machine uploads the backlog in batches (receiver accepts up to 500 lines / 256 KB per request). |
| Acknowledgement | The receiver answers `OK: <n>` **only after the punches are stored durably** (Netlify Blobs, strong consistency). Storage failure → `503`, the machine keeps and resends. |
| Receiver down | Machine retries every 60 s; nothing is lost while its log has room. |
| Database (Supabase) down | Punch is already stored and acknowledged; a `pending/` marker stays; the monitor retries with backoff (1, 2, 4 … 60 min) until the database accepts it. Console chip shows *Synchronizing* / *Errors*. |
| Public IP change | Not assumed static. A new address is refused (`rejected` state, alert), remembered privately, and an admin approves it remotely (`approve-ip`) — no branch visit. The machine resends after approval. |
| Authentication | Serial in the URL only. The handshake offers no signature, shared secret, cookie or certificate. The serial is printed on the unit, so it is an identifier, not a secret. Controls: HTTPS, registered + enabled serial, network allow-list, rate limits, size cap, dedupe, per-device secret between receiver and database, and the business rules above. Stronger options: §7. |

### Durable processing (event never silently lost)
- Every well-formed line is stored, including punches older than 72 h or with the clock ahead (counted for diagnosis);
  the database decides what they may do. In test mode only the listed test IDs are stored; in live mode every ID is.
- Idempotent: event key = sha256(serial | user ID | time | status | verify)[:40]; duplicates are counted, never re-applied.
- Database side: `duplicate` (same key), `out_of_order` (older than the last applied scan), `superseded` (older than a
  manual change), `held_late` (arrived more than 15 min after the scan — kept for authorised reconciliation, never
  changes today's status), `not_today`, `future`. The 10-minute rule is measured from the scan times, not arrival
  times, so a replay within 15 minutes gives the same answer as live delivery; later replays are held
  for reconciliation (database checks 8, 9, 12 and 13 in the isolated test).
- Concurrency: per-therapist-per-day advisory lock in the database; manual roster edits are recorded and win over older scans.

## 4. Cloud health monitor (no local process)
`biometric-receiver/netlify/functions/monitor.mjs`, scheduled every 5 minutes, **inactive until `MONITOR_ENABLED=1`**
is set in the receiver's Netlify environment (switching needs no deploy).

| State | Rule (from the measured 60–70 s heartbeat) |
|---|---|
| Online | contact within 150 s, fewer than 2 reconnects in the last hour |
| Unstable | heartbeat late (150–300 s) or ≥ 2 reconnects (gaps > 150 s) in the last hour |
| Offline | no contact for 300 s |
| Connected but rejected | the last request was refused (IP, HTTPS, rate, size) |
| Connected but forwarding failed | punches pending > 10 min and the last delivery attempt failed |
| Sync delayed | punches pending, retries in progress |
| Monitoring unavailable | `/status` shows it when the monitor has not run for 15 min; the console chip shows *Status unknown* when the last report is older than 15 min |

Recorded per machine: last accepted heartbeat, last attempted contact, last punch, last database delivery (OK and
failed, with reason), refusals by reason, network (public IP) history, firmware history, pending count, state
transitions, alert history, and uptime % inside branch hours (5-minute slots, 8 days). Admin view:
`GET /admin/devices/<SN>/health` (token only).

Alerts: raised after two consecutive bad checks (10 min) **inside branch hours only** (`opHours`), deduplicated,
reminder after 1 h, then every 6 h, and a RECOVERED notice. Delivery: any HTTPS webhook in `ALERT_WEBHOOK_URL`
(e.g. a Slack / Google Chat / Teams incoming webhook — channel to be chosen and created by the owner); without it,
alerts are written to the function log only.

### Cost estimate (Netlify Pro: 3,000 credits / month; compute 10 credits per GB-hour, 2 credits per 10k requests, 15 per production deploy)
| | 1 machine (pilot) | 10 machines | 100 machines |
|---|---|---|---|
| Heartbeats (43k requests / machine / month, ~0.25 s each) | ~39 | ~390 | ~3,900 |
| Monitor every 5 min (8,640 runs, ~1 s + 0.3 s per machine) | ~24 | ~90 | ~740 |
| **Total / month** | **~65 (2%)** | **~480 (16%)** | **~4,600 (over the plan)** |
Estimates: confirm after a week on the Usage page (Functions compute). While `MONITOR_ENABLED` is unset the schedule
costs < 1 credit a month. At fleet scale either double the heartbeat to 120 s (offline after ~6 min) or move the
receiver to a request-priced platform — a decision for later, with cost approval.

## 5. Branch console indicator
Roster header chip (same `liveRoster` switch, so off for La Bella and Thalasso): *Fingerprint: Online / Synchronizing /
Offline / Errors / Status unknown*. Reads only `state, reported_at` of the branch's machines. When not online the
tooltip says manual check-in and check-out remain available. It never disables anything.

## 6. Remote management (ADMS commands)
Queue: `POST /admin/devices/<SN>/commands {"command": …, "ttlMin": 1-60}`; the machine collects it with its next
heartbeat (`C:<id>:<cmd>`) and answers on `/iclock/devicecmd`. Each command: random id, delivered once, expires
(default 10 min), result recorded, unknown / replayed / late replies ignored, every step in `audit/`.

| Command | Purpose | Status |
|---|---|---|
| `INFO` | firmware, counts, network config (stored privately, whitelisted keys only) | implemented, **not yet verified on the machine** |
| `CHECK` | ask the machine to re-sync with the server | implemented, not yet verified |
| `ATTLOG_RESYNC` | `DATA QUERY ATTLOG` for at most 7 days (recovery after an outage; duplicates are harmless) | implemented, not yet verified |
| `REBOOT` | restart; **refused inside branch hours or when hours are not configured** | implemented, not yet verified |

Every command is **off per machine** until it has been verified on the demo machine and added to that machine's
`allowCommands`. Never implemented: firmware update, factory reset, clearing / deleting attendance, user or
fingerprint-template upload / download, enrolment of templates off the device. Enrolment stays on the machine's keypad.
Requires `RECEIVER_ADMIN_TOKEN` (set by the owner; not set yet, so the admin API is closed).

## 7. Network architecture options (for 100+ branches)
| | A. Connector on a branch PC | B. Managed gateway (small box, outbound VPN or signed forwarding) | C. Static ISP IP + controls (current pilot style) | D. Native device authentication |
|---|---|---|---|---|
| Hardware | none (existing PC) | ~₹4–10k per branch (estimate) | none | none |
| Monthly | none | ~₹0–300 (optional SIM / VPN service) | ISP static-IP fee, varies (ask ISP) | none |
| Security | signed requests; depends on the PC's hygiene | strong: per-branch key, machine never on the internet | moderate: anyone inside the branch network can pose as the machine | n/a |
| Auto-recovery | poor: PC sleeps, updates, gets switched off | good (watchdog, always-on) | good | — |
| Dynamic IP / CGNAT | works | works | **fails** (needs a real static IP) | — |
| Remote troubleshooting | fair (remote desktop) | excellent (remote shell, LAN diagnostics) | limited to what the machine reports | — |
| Support effort at 100+ | high | low after rollout (pre-configured, plug in) | medium (IP changes, ISP tickets) | — |
| Availability | now | needs purchase approval | depends on ISP | **not offered** by this firmware's push protocol (checked: no auth header, cookie or signature in the handshake); ask the vendor about newer push versions |

Recommendation: keep C with the remote `approve-ip` flow for the pilot (no cost, works today); plan B for the fleet,
pre-configured centrally so a branch only plugs it in. Never expose port 4370, the router admin page or the machine to
the internet; never remove the IP rule without a signed alternative in place. No purchase without approval.

## 8. Seven-day endurance test (Defence Colony machine → isolated demo only)
Prerequisites: monitor enabled (`MONITOR_ENABLED=1`, `opHours` set), alert webhook chosen, `RECEIVER_ADMIN_TOKEN` set.
Collected automatically: heartbeat gaps, uptime % in branch hours, reconnects and durations, IP changes, delivery
outcomes, refusals, firmware. Controlled tests (outside branch hours, branch approval for anything physical):
| Day | Test | Pass when |
|---|---|---|
| 1 | baseline, no intervention | ≥ 99% uptime in hours, no unexplained gap > 5 min |
| 2 | power-cycle the machine | back Online < 3 min, no alert storm, scans during the gap delivered |
| 3 | unplug internet / router WAN 15 min (branch approval) with 2 test scans | Offline alert after 10 min, RECOVERED, both scans delivered once, 10-min rule correct |
| 4 | receiver outage simulated (test device record disabled, then re-enabled) | machine retries, no loss |
| 4 | database outage simulated (wrong anon key name on a test device) | state *forwarding failed*, retries, delivered after fix |
| 5 | duplicate delivery (`ATTLOG_RESYNC` for today, once verified) | all `duplicate`, nothing re-applied |
| 6 | router restart (branch approval) | same as day 3; note any IP change and the approve-ip flow |
| 7 | `REBOOT` command outside hours (only if verified) | reboot, back Online, audit trail complete |
Report: uptime %, longest gap, every alert with time-to-recover, punches sent vs delivered (must match).

## 9. Deploy and rollback
- Receiver: commit on `demo`, cherry-pick to `biometric-receiver`, push → Netlify `cognitiveadms` deploys (15 credits;
  batch changes). Rollback: Netlify "Publish deploy" on the previous deploy, or revert the cherry-pick.
- Monitor on / off: `MONITOR_ENABLED` env var (no deploy).
- Database: migration file above; production only with approval; rollback file above.
- Console chip: part of the scheduler build; off unless the tenant's `liveRoster` switch is on.

## 10. Security limitations (accepted for the pilot)
- Machine identity = serial + network + HTTPS (no device signature available).
- Carrier CIDR on the pilot allow-list is a temporary hotspot rollback; remove after a stable week.
- The pilot seed record (`devices.seed.mjs`) still holds the pilot serial and network; move it to the Blobs registry once
  `RECEIVER_ADMIN_TOKEN` is set, then remove it from the repository (git history keeps old values).

## 11. Blockers before production (owner decisions)
1. Set `RECEIVER_ADMIN_TOKEN` (≥ 24 chars) in `cognitiveadms`; choose an alert channel (`ALERT_WEBHOOK_URL`).
2. Approve enabling the monitor (`MONITOR_ENABLED=1`, ~24 credits / month for one machine).
3. Router reservation at the pilot branch (owner signs in; instructions kept privately).
4. Run the 7-day endurance test; verify each remote command on the demo machine.
5. Business: written employee consent (DPDP Act), retention period for punches, staff instructions.
6. Production: apply the migration to the client database, register the device, link staff, switch the branch on —
   each with explicit approval. No merge to `main` until then.
