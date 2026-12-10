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
    ipPolicy: 'learn',          // the first public IP seen is pinned; a different IP is refused
    allowedIps: [],
    tzOffsetMin: 330
  }
];
