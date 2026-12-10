# Cognitive Systems biometric receiver

Receives ZKTeco ADMS ("iClock" push) traffic from registered fingerprint machines. Deployed as its own Netlify
project with base directory `biometric-receiver`; it shares no code, settings or credentials with the scheduler.

Current phase: device connectivity and test punches only. Nothing is forwarded to any scheduler database.

| Path | Purpose |
|---|---|
| `/iclock/cdata`, `/iclock/getrequest`, `/iclock/registry`, `/iclock/push`, `/iclock/ping`, `/iclock/devicecmd` | device protocol |
| `/status` | connection status per device (serial masked; full detail with the admin token) |
| `/admin/devices[/SN]` | GET list, `PUT` add / change a device, `POST /admin/devices/SN/reset-ip` (only when `RECEIVER_ADMIN_TOKEN` is set) |

Device protection: registered + enabled serial, HTTPS only, public-IP pinning (`learn`: first IP seen; `pin`: list),
per-device and per-IP rate limits, 256 KB upload cap. Punch handling: replay window (default 72 h back, 10 min ahead),
duplicates detected by hash of serial + user ID + time + status + verify mode. Fingerprint templates, photos, user
records and operation logs are never requested and are dropped unread.

Add a machine without a rebuild:

    curl -X PUT https://<receiver>/admin/devices/<SN> -H "Authorization: Bearer $RECEIVER_ADMIN_TOKEN" \
      -d '{"label":"K40 Pro","tenant":"labella","branch":"cp","enabled":true,"mode":"test"}'

Tests: `scripts/verify-today.mjs` area 19 (in-memory store, no network).
