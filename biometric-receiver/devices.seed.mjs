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
    // TEMPORARY PILOT CONFIGURATION ONLY. Mobile carrier block observed 10 Dec 2026 while the machine was on a phone
    // hotspot (rotated across 106.192.192.1-106.192.207.1). Shared with other subscribers of that carrier, so it is NOT
    // a production control. Replace before any live use; see README "Device authentication".
    allowedIps: ['106.192.192.0/20'],
    allowedPins: { '9001': 'ABTest', '9002': 'Abd' },   // synthetic test users only; any other device ID is not stored
    tzOffsetMin: 330
  }
];
