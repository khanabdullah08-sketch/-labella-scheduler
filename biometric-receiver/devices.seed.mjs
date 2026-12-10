/* Built-in device registry, used only when the store has no record for a serial.
   New machines are added at run time through the admin API (PUT /admin/devices/<SN>), no rebuild needed.
   Everything is off unless enabled: true. */
export const SEED_DEVICES = [
  {
    sn: 'GED7262401464',
    label: 'K40 Pro pilot',
    tenant: 'labella',
    branch: 'def',              // Defence Colony
    enabled: true,
    mode: 'test',               // punches stay in this receiver; nothing reaches a scheduler database
    requireHttps: true,
    ipPolicy: 'pin',            // only allowedIps
    // TEMPORARY PILOT TEST POLICY ONLY (not a production control; see README "Device authentication"):
    //  - 106.219.120.248  La Bella Defence Colony Wi-Fi public IPv4, observed 10 Dec 2026 18:12 IST from the salon LAN
    //                     (192.168.1.0/24). NOT verified as static: if the ISP changes it, the machine is refused as
    //                     ip_not_allowed and the new address appears in the iclock function log.
    //  - 106.192.192.0/20 ROLLBACK: the iPhone hotspot's mobile carrier block (rotated 106.192.192.1-.207.1). Shared with
    //                     other subscribers of that carrier. Remove once the salon Wi-Fi has been stable for a few days.
    allowedIps: ['106.219.120.248', '106.192.192.0/20'],
    allowedPins: { '9001': 'ABTest', '9002': 'Abd' },   // synthetic test users only; any other device ID is not stored
    // ISOLATED DEMO database only (Supabase org "Cognitive Demo", free plan, project aura-demo). Never a client database.
    // The anon key is read from the DEMO_SUPABASE_ANON_KEY environment variable; the per-device secret is generated
    // and kept by this receiver, and only its sha256 is provisioned in the demo database.
    forward: { url: 'https://qryobcwajikgjwlwuyvp.supabase.co', anonKeyEnv: 'DEMO_SUPABASE_ANON_KEY' },
    tzOffsetMin: 330
  }
];
