# Cognitive Systems biometric receiver

Receives ZKTeco ADMS ("iClock" push) traffic from registered fingerprint machines. Deployed as its own Netlify
project with base directory `biometric-receiver`; it shares no code, settings or credentials with the scheduler.

Current phase: device connectivity and test punches only. Nothing is forwarded to any scheduler database.

| Path | Purpose |
|---|---|
| `/iclock/cdata`, `/iclock/getrequest`, `/iclock/registry`, `/iclock/push`, `/iclock/ping`, `/iclock/devicecmd` | device protocol |
| `/status` | public: connectivity only (state, masked serial, counts). With the admin token (`Authorization: Bearer`, never in the URL): serial, test users, stored punches, pinned IPs, capabilities |
| `/admin/devices[/SN]` | GET list, `PUT` add / change a device, `POST /admin/devices/SN/reset-ip` (only when `RECEIVER_ADMIN_TOKEN` is set) |

Device protection: registered + enabled serial, HTTPS only, public-IP pinning (`learn`: first IP seen; `pin`: list of IPs or IPv4 CIDR),
per-device and per-IP rate limits, 256 KB upload cap. Punch handling: replay window (default 72 h back, 10 min ahead),
duplicates detected by hash of serial + user ID + time + status + verify mode. Fingerprint templates, photos, user
records and operation logs are never requested and are dropped unread. Only device user IDs in `allowedPins` are stored.

## Device authentication: limits and the plan for more branches

What the ZKTeco ADMS push protocol gives us (K40 Pro, firmware 8.0.4.3, push 2.4.1):

- The machine identifies itself only by the serial number in the URL (`?SN=`). The serial is printed on the unit and
  shown in its menus, so it is an identifier, not a secret.
- No per-request signature, shared secret or client certificate was offered in the handshake. The handshake
  capabilities (headers, cookie / authorization presence, push version) are recorded and visible on the admin status page.
- HTTPS protects the traffic in transit; it does not prove which machine is sending.

So anyone who learns the serial and can send from an allowed network could submit fake punches. Controls in place:
HTTPS only, registered + enabled serial, network pin, rate limits, replay window, deduplication, test-user allowlist,
and a business-rule limit: a punch can only log a therapist **in** (logout stays manual in the console), so the worst
case is a wrong "arrived" time that staff can see and correct.

Current pilot setting (TEMPORARY): the carrier block `106.192.192.0/20` from a phone hotspot. It is shared with other
subscribers of that carrier and must not be used for live operation.

Proposed approach per branch, in order of preference:

1. **Fixed public IP from the branch's ISP** (verified with the ISP or the router's WAN page, and confirmed by watching
   the address the receiver sees over several days and router restarts) + serial + HTTPS. No extra hardware.
2. **Branch without a fixed IP: a small on-site relay** (e.g. a Raspberry Pi-class box on the salon LAN). The machine
   talks to the relay over the LAN only; the relay forwards to this receiver with a per-branch secret (HMAC-signed
   requests), so authentication no longer depends on the network. One relay can serve several machines in a branch.
3. Always: one registry record per machine (tenant, branch, network rule, allowed user IDs) via the admin API, so new
   machines and branches are configuration, not code; alerts when a known machine reports from an unexpected network.

Never: open port 4370 to the internet, or rely on the serial number alone.

Add a machine without a rebuild:

    curl -X PUT https://<receiver>/admin/devices/<SN> -H "Authorization: Bearer $RECEIVER_ADMIN_TOKEN" \
      -d '{"label":"K40 Pro","tenant":"labella","branch":"cp","enabled":true,"mode":"test"}'

Tests: `scripts/verify-today.mjs` area 19 (in-memory store, no network).
