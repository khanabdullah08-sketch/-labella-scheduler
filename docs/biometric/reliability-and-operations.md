# Fingerprint attendance — reliability, monitoring and remote management

Status (10 Dec 2026, 21:05 IST): monitor **live** on the receiver, 7-day endurance test started; **production activation is NOT approved**. Everything below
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
| Public IP change | Not assumed static. A new address is refused (`rejected` state, alert), remembered privately, and approved remotely only after a branch contact confirms it from the branch Wi-Fi (§7a) — no visit. The machine resends after approval. |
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

## 4. Cloud health monitor (no local process) — LIVE since 10 Dec 2026 21:05 IST
`biometric-receiver/netlify/functions/monitor.mjs`, Netlify scheduled function every 5 minutes, switched on by
`MONITOR_ENABLED=1`. **Verified:** a change to a Netlify environment variable takes effect only after a redeploy
(variable set 15:21 UTC, no run at 15:25 / 15:30; first run 15:35 right after the deploy). So anything routine lives
in the receiver's private runtime store, not in environment variables: devices, networks, Telegram chat, commands.
Measured run time: ~1.4 s (one machine, incl. the database health report).

| State | Rule (from the measured 60–70 s heartbeat) |
|---|---|
| Online | contact within 150 s, fewer than 2 reconnects in the last hour |
| Unstable | heartbeat late (150–300 s) or ≥ 2 disconnections (gaps > 150 s) in the last hour |
| Offline | no contact for 300 s |
| Connected but rejected | the last request was refused (unapproved IP = "public IP changed", HTTPS, rate, size) |
| Connected but forwarding failed | punches pending > 10 min and the last delivery attempt failed |
| Sync delayed | punches pending, retries in progress |
| Monitoring unavailable | monitor silent > 15 min (`/status`); console chip *Status unknown* when the last report is > 15 min old; watchdog alert (below) |

### Alerts (Telegram, free)
Telegram Bot API: free, no recurring cost. The bot token is an environment variable (secret); the chat is linked
with a one-time code and stored privately (no redeploy to change it). The generic `ALERT_WEBHOOK_URL` sends
`{"text": …}` and is **not** Telegram-compatible on its own (Telegram needs the token in the URL and a `chat_id`),
hence the dedicated adapter. Messages carry the machine label, client / branch codes and a masked serial only:
no staff names or IDs, secrets, IP addresses or MAC addresses.

| Alert | When | Hours |
|---|---|---|
| OFFLINE | 2 consecutive offline checks (10 min) | branch hours only (always recorded) |
| ATTENDANCE PENDING | punches waiting > 30 min | branch hours only |
| PUBLIC IP CHANGED / REQUESTS REJECTED | 2 consecutive rejected checks | 24 h |
| DATABASE FORWARDING FAILED | 2 consecutive checks | 24 h |
| NETWORK CHANGED (accepted, inside the approved range) | once per change | 24 h |
| RECOVERED | after any of the above, with how long it lasted | 24 h |
| MONITORING STOPPED / RESTORED | the machine's heartbeat checks the monitor's last run every 10 min; > 20 min silent → alert, max every 6 h | 24 h |
| DAILY RELIABILITY | first check after 00:05 IST, for the previous day | — |
Escalation: reminder after 1 h, then every 6 h while it lasts. Remaining gap: if the machine *and* the monitor are
both down, nobody is told — closing it needs an external dead-man check (e.g. healthchecks.io free plan pinged by
`HEALTHCHECK_PING_URL`, code ready; creating that account needs your approval).

### Cost
Netlify Pro: 3,000 credits / month; compute 10 credits per GB-hour, 2 per 10k requests, 15 per production deploy.
Measured figures are recorded every day (requests and milliseconds per machine, monitor runs and milliseconds) and
reported in the daily summary; the Netlify Usage page is the reference.
| | 1 machine | 10 machines | 100 machines |
|---|---|---|---|
| Heartbeats (43k requests / machine / month, ~0.25 s) | ~39 | ~390 | ~3,900 |
| Monitor (8,640 runs, measured 1.4 s for one machine, ~0.3 s per extra) | ~35 | ~110 | ~760 |
| **Total / month** | **~75 (2.5%)** | **~500** | **~4,700 (over the plan)** |

## 5. Branch console indicator
Roster header chip (same `liveRoster` switch, so off for La Bella and Thalasso): *Fingerprint: Online / Synchronizing /
Offline / Errors / Status unknown*. Reads only `state, reported_at` of the branch's machines. When not online the
tooltip says manual check-in and check-out remain available. It never disables anything.

## 6. Remote management (ADMS commands)
Queue: `POST /admin/devices/<SN>/commands {"command": …, "ttlMin": 1-60, "notBeforeMin": 0-1440}`; the machine
collects it with its next heartbeat (`C:<id>:<cmd>`) and answers on `/iclock/devicecmd`. Each command: random id,
delivered once, expires, unknown / replayed / late replies ignored, every step audited. The receiver also records the
**observed effect** (new handshake after a restart or re-sync, uploaded lines after a resend, info keys received);
a command is marked `verified` only when the acknowledgement *and* the effect were seen.

| Command | Purpose | Status on the demo machine |
|---|---|---|
| `INFO` | firmware, counts (network keys stored privately, whitelisted keys only) | **pending test** |
| `CHECK` | ask the machine to re-sync with the server | pending test |
| `ATTLOG_RESYNC` | `DATA QUERY ATTLOG` for at most 7 days; resent punches are duplicates and change nothing | pending test |
| `REBOOT` | restart; never delivered inside branch hours (La Bella 11:00–00:30), even if queued | pending test (after 00:30 IST) |

Each command is off per machine until verified and added to that machine's `allowCommands`. Never implemented:
firmware update, factory reset, clearing / deleting attendance, user or fingerprint-template transfer.

## 7a. Approving a new branch IP remotely (no visit, never on the serial alone)
1. The machine connects from an unapproved address → refused (it keeps its punches), the address is stored
   privately, Telegram alert *PUBLIC IP CHANGED*.
2. Admin: `POST /admin/devices/<SN>/ip-confirmation` (optionally `{"autoApprove": false}` or `{"replace": true}`)
   → a one-time link, valid 60 min (max 240), stored only as a hash.
3. The branch manager opens the link **on a phone connected to the branch Wi-Fi with mobile data off** and presses
   Confirm. The receiver compares the phone's public address with the refused machine address: same connection →
   confirmed; different (e.g. mobile data) → "not on the branch Wi-Fi", 5 wrong attempts lock the link. Opening the
   link (link previews) changes nothing; only the button does.
4. Pre-authorised (default): the address is approved at once and the machine reconnects within a minute.
   Otherwise the admin approves with `POST /admin/devices/<SN>/approve-ip {"ip": …}` — refused unless that exact
   address was confirmed by the branch in the last 24 h.
5. Audit: `ip_confirmation_created`, `ip_confirm_mismatch`, `ip_confirmed_by_branch`, `network_changed` (before /
   after). Telegram: *BRANCH CONFIRMED NETWORK*. No commit or redeploy at any step.
Later, for a branch with a managed gateway (option B) the gateway's signed report replaces the phone confirmation.

Message for the branch manager (copy, add the link):
> Hello, the fingerprint machine's internet address has changed. Please connect your phone to the salon Wi-Fi,
> switch off mobile data, open this link and press Confirm: <link>. It takes 10 seconds. Thank you.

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

## 8. Seven-day endurance test — started 10 Dec 2026 21:05 IST (Defence Colony machine → isolated demo only)
Recorded automatically, 24 h a day, from real requests (not from the monitor, so a missing check never counts as
up): accepted heartbeats, expected (60 s) vs observed interval (avg / max), disconnections (gap > 150 s) with
duration, explained (after a remote restart) or unexplained, longest, recovery durations, uptime over 24 h and inside
branch hours, public IP changes, rejected requests by reason, database deliveries ok / failed (slowest), database
health probes every 5 min ok / failed, pending events, monitor checks done vs expected, measured requests / compute
→ credits. Device→receiver and receiver→database are reported separately. A Telegram summary arrives after midnight
for the previous day; any day on demand: `GET /admin/devices/<SN>/daily?date=YYYY-MM-DD`.

Tests, all remote unless marked (nothing during branch hours that could disturb the branch):
| When | Test | Pass when |
|---|---|---|
| days 1–7 | passive recording | ≥ 99% branch-hours uptime, no unexplained gap > 5 min |
| after Telegram is linked | test notification | received |
| any time | `INFO`, `CHECK` | acknowledged + effect seen |
| after 00:30 IST | `ATTLOG_RESYNC` for the day | all resent punches are `duplicate`, nothing re-applied |
| after 00:30 IST | `REBOOT` (scheduled window) | machine back online < 3 min, outage marked explained |
| any time | receiver → database outage: a test device pointed at a wrong key name | *forwarding failed* alert, recovery after fix |
| optional, branch approval | power cycle / router restart by the manager (message below) | alert after 10 min, RECOVERED, punches delivered once |
Mark controlled events with `POST /admin/devices/<SN>/note {"text": …}` so the summary can be read against them.

Message for the branch manager if a physical step is ever needed:
> Hello, for a quick test of the fingerprint machine: after closing tonight, please switch the machine off at the
> plug, wait 30 seconds and switch it on again. Nothing else is needed. Thank you.

## 9. Deploy and rollback
- Receiver: commit on `demo`, cherry-pick to `biometric-receiver`, push → Netlify `cognitiveadms` deploys (15 credits;
  batch changes). Rollback: Netlify "Publish deploy" on the previous deploy, or revert the cherry-pick.
- Monitor on / off: `MONITOR_ENABLED` env var (no deploy).
- Database: migration file above; production only with approval; rollback file above.
- Console chip: part of the scheduler build; off unless the tenant's `liveRoster` switch is on.

## 10. Security limitations and repository exposure
- Machine identity = serial + approved network + HTTPS (no device signature in this firmware's push protocol).
- The carrier block on the pilot allow-list is a temporary hotspot rollback; remove after a stable week.
- Repository audit (10 Dec): no service-role keys, passwords, bot tokens, private keys or `.env` files in the code or
  its history; Supabase `anon` keys are public by design (protected by RLS). **Exposed in the public history**:
  the pilot serial, the machine and router MAC addresses, the salon's public and LAN addresses, the Wi-Fi name, the
  isolated demo project reference, and one mobile number used in a phone-format test. Nothing needs rotating as a
  credential; recommended: treat the serial and the salon address as known (they are, by design, not secrets),
  change the machine's keypad admin PIN if it was ever shared, and replace the phone number in that test.
- The committed seed is now synthetic; the real pilot record moves to the private registry with the next deploy.
- Making the repository private: no cost (GitHub Free allows private repositories); Netlify keeps building as
  long as its GitHub App has access to the repository (Netlify → Team → Git access / GitHub App "Repository
  access": "All repositories" or this one selected) — check before switching, then trigger one deploy per site to
  confirm. Side effects: raw.githubusercontent.com links stop working without a token (used once to load SQL into
  the demo database); existing clones or forks keep the history. Rewriting history (to remove the values above)
  breaks every clone and needs a force push on all branches — only with your approval, and only after private.

## 11. Blockers before production (owner decisions)
1. Telegram bot token + new admin token in the receiver environment (steps in `telegram-setup.md`), then one redeploy.
2. Remote command tests and the 7-day endurance record (in progress).
3. Optional free dead-man check (healthchecks.io account) — approval needed to create the account.
4. Router reservation at the pilot branch (owner signs in; instructions kept privately) — no longer urgent:
   address changes can now be approved remotely.
5. Repository: decide on private visibility (assessment in §10).
6. Business: written employee consent (DPDP Act), retention period for punches, staff instructions.
7. Production: apply the migration to the client database, register the device, link staff, switch the branch on —
   each with explicit approval. No merge to `main` until then.

