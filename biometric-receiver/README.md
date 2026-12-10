# Cognitive Systems biometric receiver

Receives ZKTeco ADMS ("iClock" push) traffic from registered fingerprint machines. Deployed as its own Netlify
project with base directory `biometric-receiver`; it shares no code, settings or credentials with the scheduler.

Current phase: pilot. One machine forwards test punches to the **isolated demo database** only. Operations guide:
`docs/biometric/reliability-and-operations.md` (monitor, alerts, remote commands, network options, endurance test).

| Path | Purpose |
|---|---|
| `/iclock/cdata`, `/iclock/getrequest`, `/iclock/registry`, `/iclock/push`, `/iclock/ping`, `/iclock/devicecmd` | device protocol |
| `/status` | public: connectivity only (state, health, masked serial, counts, monitor freshness). With the admin token (`Authorization: Bearer`, never in the URL): serial, test users, stored punches, network, capabilities |
| `/admin/devices[/SN]` | GET list, `PUT` add / change a device (only when `RECEIVER_ADMIN_TOKEN` is set) |
| `/admin/devices/SN/health` | uptime, transitions, alerts, gaps, network and firmware history, audit |
| `/admin/devices/SN/reset-ip`, `/approve-ip` | re-learn the network, or approve the last refused address remotely |
| `/admin/devices/SN/commands` | queue / list remote commands (opt-in per machine via `allowCommands`) |
| scheduled `monitor` | every 5 min, inactive until `MONITOR_ENABLED=1`: retries pending deliveries, health states, alerts |

Environment (receiver project only): `RECEIVER_ADMIN_TOKEN` (≥ 24 chars), `ALERT_WEBHOOK_URL` (optional HTTPS
webhook), `MONITOR_ENABLED`, and public anon keys of the target databases named `<NAME>_ANON_KEY`
(e.g. `DEMO_SUPABASE_ANON_KEY`). Never a service-role key or any scheduler variable.

Durability: a punch is acknowledged to the machine only after it is stored; storage failure → 503 and the machine
resends. Database delivery is retried by the monitor until accepted; the database applies the attendance rules and is
idempotent by event key. Old and clock-drifted punches are stored too (counted), never silently dropped.

Device protection: registered + enabled serial, HTTPS only, public-IP rule (`learn`: first IP seen; `pin`: list of IPs
or IPv4 CIDR), per-device and per-IP rate limits, 256 KB upload cap, dedupe key = hash of serial + user ID + time +
status + verify mode. Fingerprint templates, photos, user records and operation logs are never requested and are
dropped unread. In test mode only user IDs in `allowedPins` are stored.

## Device authentication: limits
The ADMS push protocol identifies a machine only by the serial in the URL; the K40 Pro's handshake offers no
signature, shared secret, cookie or client certificate. The serial is an identifier, not a secret. HTTPS protects
the traffic, not the sender. Controls: HTTPS, registered serial, network rule, rate limits, dedupe, a per-device secret
between this receiver and the database, and the attendance rules. Options for branches without a fixed IP (connector,
managed gateway, static IP) are compared in the operations guide. Never: open port 4370 to the internet, or rely on
the serial number alone. The pilot's carrier block in `devices.seed.mjs` is a temporary hotspot rollback.

Add a machine without a rebuild:

    curl -X PUT https://<receiver>/admin/devices/<SN> -H "Authorization: Bearer $RECEIVER_ADMIN_TOKEN" \
      -d '{"label":"K40 Pro","tenant":"<tenant>","branch":"<code>","enabled":true,"mode":"test","opHours":{"open":600,"close":1320}}'

Tests: `scripts/verify-today.mjs` area 19 (in-memory store, no network).
