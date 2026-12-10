/* Synthetic example only. Real machines live in the receiver's private runtime registry (Netlify Blobs
   devices/<SN>), added and changed through the admin API with no commit or redeploy:
     PUT /admin/devices/<SN>   (Authorization: Bearer $RECEIVER_ADMIN_TOKEN)
   Never commit a real serial number, network address, staff ID or database reference here. */
export const SEED_DEVICES = [
  {
    sn: 'EXAMPLE0000001',
    label: 'Example machine (synthetic)',
    tenant: 'example',
    branch: 'example',
    enabled: false,                    // examples never answer
    mode: 'test',
    requireHttps: true,
    ipPolicy: 'pin',
    allowedIps: ['203.0.113.10'],      // RFC 5737 documentation address
    allowedPins: { '9001': 'Test user' },
    forward: null,
    tzOffsetMin: 330,
    opHours: { open: 660, close: 1470 },   // 11:00 to 00:30 local
    allowCommands: []
  }
];
