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
    ipPolicy: 'pin',            // only allowedIps. Observed 10 Dec 2026: the machine was on a phone hotspot and its carrier
    allowedIps: ['106.192.192.0/20'],   // rotated it across 106.192.192.1-106.192.207.1. Update when it moves to the salon Wi-Fi.
    allowedPins: { '9001': 'ABTest', '9002': 'Abd' },   // synthetic test users only; any other device ID is not stored
    tzOffsetMin: 330
  }
];
