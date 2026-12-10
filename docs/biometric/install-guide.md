# Installing a fingerprint machine at a branch (non-technical guide)

Time: about 30 minutes at the branch. Nothing is installed on branch computers and no router change is needed
for the machine to work. Adding a machine is configuration only — no code change or redeploy.

## Before the visit (Cognitive Systems admin)
1. Note the machine's serial number (sticker on the back, or Menu > System Info > Device Info).
2. Register it in the receiver: `PUT /admin/devices/<SN>` with tenant, branch, label, branch hours (`opHours`),
   `enabled: true`, `mode: 'test'`, no `allowedIps` yet (the branch network is approved during the visit, step 7).
3. Register it in the branch's database: `biometric_register_device(<SN>, <tenant>, <branch code>, <label>)`, then
   provision the receiver-generated secret hash with `biometric_set_device_secret` (the hash appears in the
   receiver's private function log). Leave the branch switch **off**.

## At the branch (anyone can follow this)
1. Plug the machine into power near the Wi-Fi router. Wait for the home screen.
2. Press **Menu** and sign in with the machine's admin PIN (set one if it has none, and write it down for the manager).
3. **COMM > Wireless Network**: pick the branch Wi-Fi and type its password. Wait for the Wi-Fi icon.
4. **COMM > Ethernet**: switch **DHCP OFF**. Enter the address the admin gave you (a free address at the top of the
   branch network, for example `.200`), mask `255.255.255.0`, gateway = router address, **DNS `8.8.8.8`**. Save.
   (This screen is the only place with a DNS field; Wi-Fi uses the same settings.)
5. **COMM > Cloud Server Setting**: Server mode **ADMS**, Enable Domain Name **ON**, Server Address
   `cognitiveadms.netlify.app`, Enable Proxy **OFF**, HTTPS **ON**. Save.
6. Restart the machine (Menu > System > Restart or power off / on).
7. The machine now tries to connect and is held back until the branch network is confirmed. The admin sends a
   one-time link; open it **on a phone on the branch Wi-Fi with mobile data off** and press Confirm (the receiver
   checks that the phone and the machine use the same internet connection). Within 2 minutes a small cloud / link
   icon appears on the machine and the admin sees "CONNECTED" on https://cognitiveadms.netlify.app/status.
8. Enrol each therapist on the keypad (User Mgt > New User): user ID = the number the admin gives you, fingerprint
   twice. **Do not enrol managers.** Fingerprints never leave the machine.
9. Test: a test user scans once → "checked in" on the console within ~15 s. Scan again after 10 minutes → logged out.

## After the visit (admin)
1. Link each enrolled user ID to the therapist (`biometric_link`).
2. When the manager is ready: `biometric_set_branch(<branch>, true)`. Scans before this moment never act.
3. Switch the device to `mode: 'live'` once the test users are removed.
4. Watch the monitor for a day (state Online, uptime in branch hours).

## If it does not connect
- No cloud icon, nothing on the status page: DNS is the usual cause — repeat step 4 and restart.
- Status page says "rejected": the branch's internet address changed; the admin sends a new confirmation link (same as step 7).
- Anything else: the console keeps working; staff use manual check-in / check-out.
