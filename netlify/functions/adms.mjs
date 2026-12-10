/* DEMO-ONLY ZKTeco ADMS (iClock "push") receiver: device connectivity phase.
 *
 *   GET  /iclock/cdata?SN=..&options=all   handshake → device options
 *   GET  /iclock/getrequest?SN=..          heartbeat → "OK" (no commands are ever queued)
 *   POST /iclock/cdata?SN=..&table=..      data upload → "OK", body read for its size only, never stored
 *   POST /iclock/devicecmd?SN=..           command result → "OK"
 *   POST /iclock/registry, GET /iclock/push, GET /iclock/ping   newer push-protocol variants
 *   GET  /adms-status                      plain status page (last contact, firmware, counters)
 *
 * Refuses to run on the production deploy. Writes nothing to any database: the status is kept in this deploy's own
 * Netlify Blobs store (getDeployStore), which disappears with the deploy.
 * Only the registered pilot device is answered (serial AND, once pinned, the centre's public IP); anything else gets
 * a bare 404. Fingerprint templates, face/photo data and user records are never requested (TransFlag = AttLog only)
 * and are discarded unread if a device sends them anyway. No therapist / attendance logic yet. */

export const config = { path: ['/iclock/*', '/adms-status'] };

const PILOT_SN = 'GED7262401464';
/* The centre's public IP(s). Empty until the first contact is seen; then add it here (or ADMS_ALLOWED_IPS). */
const PINNED_IPS = [];
const MAX_BODY = 64 * 1024;

const text = (body, status = 200) => new Response(body, {
  status, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }
});
const notFound = () => text('Not found', 404);

function allowedIps() {
  const env = (globalThis.process?.env?.ADMS_ALLOWED_IPS || '').split(',').map(s => s.trim()).filter(Boolean);
  return [...PINNED_IPS, ...env];
}

async function openStore(context) {
  if (context && context.__store) return context.__store;           // tests
  try { const { getDeployStore } = await import('@netlify/blobs'); return getDeployStore('adms-pilot'); }
  catch { return null; }
}
async function readStatus(store) {
  try { return (store && await store.get('status', { type: 'json' })) || {}; } catch { return {}; }
}
async function bump(store, patch, counter) {
  if (!store) return;
  try {
    const s = await readStatus(store);
    s.counts = s.counts || {};
    if (counter) s.counts[counter] = (s.counts[counter] || 0) + 1;
    await store.setJSON('status', { ...s, ...patch, counts: s.counts });
  } catch { /* status is best effort: the device must always get its answer */ }
}

/* Only harmless device facts from the heartbeat INFO field: firmware, counts, local IP. */
function parseInfo(info) {
  const p = String(info || '').split(',');
  return p.length >= 6 ? { firmware: p[0].slice(0, 40), users: +p[1] || 0, fingerprints: +p[2] || 0,
    records: +p[3] || 0, deviceIp: p[4].slice(0, 40) } : null;
}

function options(sn) {
  return [
    'GET OPTION FROM: ' + sn,
    'ATTLOGStamp=None',
    'OPERLOGStamp=9999',          // do not upload the operation log (it carries user / enrolment records)
    'ATTPHOTOStamp=9999',         // no photos
    'ErrorDelay=60',
    'Delay=30',                   // heartbeat every 30 s
    'TransTimes=00:00;14:05',
    'TransInterval=1',
    'TransFlag=TransData AttLog', // attendance punches only: no OpLog, EnrollUser, EnrollFP, FPImag, AttPhoto
    'Realtime=1',
    'Encrypt=None',
    'ServerVer=2.4.1',
    'PushProtVer=2.4.1',
    'PushOptionsFlag=1'
  ].join('\n') + '\n';
}

function status(s) {
  if (!s.lastSeen) return 'NOT CONNECTED YET\n\nNo request from the pilot device has reached this server.\n';
  const ago = Math.round((Date.now() - Date.parse(s.lastSeen)) / 1000);
  const live = ago < 120;
  return [
    live ? 'CONNECTED' : 'LAST SEEN ' + Math.round(ago / 60) + ' min ago',
    '',
    'Device:         ' + PILOT_SN,
    'Last contact:   ' + s.lastSeen + '  (' + ago + ' s ago)',
    'Last request:   ' + (s.lastKind || '-'),
    'Handshake:      ' + (s.handshakeAt || 'not yet'),
    'Firmware:       ' + (s.info?.firmware || 'not reported yet'),
    'Push version:   ' + (s.pushver || 'not reported yet'),
    'Users / FP:     ' + (s.info ? s.info.users + ' / ' + s.info.fingerprints : '-'),
    'Over HTTPS:     ' + (s.https === undefined ? '-' : s.https ? 'yes' : 'NO'),
    'IP pinned:      ' + (allowedIps().length ? 'yes' : 'no (pin after first contact)'),
    'Counts:         ' + Object.entries(s.counts || {}).map(([k, v]) => k + '=' + v).join(', '),
    'Refused:        ' + (s.refused || 0) + ' request(s) from other devices / addresses',
    ''
  ].join('\n');
}

export default async function handler(req, context = {}) {
  const env = globalThis.process?.env || {};
  const deployContext = context.deploy?.context || env.CONTEXT || '';
  if (deployContext === 'production') return notFound();

  const url = new URL(req.url);
  const store = await openStore(context);
  if (url.pathname === '/adms-status') return text(status(await readStatus(store)));

  const sn = url.searchParams.get('SN') || '';
  const ip = context.ip || req.headers.get('x-nf-client-connection-ip') || '';
  const pins = allowedIps();
  if (sn !== PILOT_SN || (pins.length && !pins.includes(ip))) {
    const s = await readStatus(store);
    await bump(store, { refused: (s.refused || 0) + 1 });
    return notFound();
  }
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MAX_BODY) return text('Payload too large', 413);

  const route = url.pathname.replace(/\/+$/, '').split('/').pop();
  const seen = { lastSeen: new Date().toISOString(), https: url.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https' };
  console.log('[adms] ' + req.method + ' ' + route + ' table=' + (url.searchParams.get('table') || '-') + ' ip=' + ip);

  if (req.method === 'GET' && (route === 'cdata' || route === 'push')) {
    await bump(store, { ...seen, lastKind: 'handshake', handshakeAt: seen.lastSeen,
      pushver: (url.searchParams.get('pushver') || '').slice(0, 20) || undefined }, 'handshake');
    return text(options(sn));
  }
  if (req.method === 'GET' && route === 'getrequest') {
    const info = parseInfo(url.searchParams.get('INFO'));
    await bump(store, { ...seen, lastKind: 'heartbeat', ...(info ? { info } : {}) }, 'heartbeat');
    return text('OK');
  }
  if (req.method === 'GET' && route === 'ping') {
    await bump(store, { ...seen, lastKind: 'ping' }, 'ping');
    return text('OK');
  }
  if (req.method === 'POST' && route === 'registry') {
    await bump(store, { ...seen, lastKind: 'registry' }, 'registry');
    return text('RegistryCode=' + PILOT_SN.slice(-6));
  }
  if (req.method === 'POST' && (route === 'cdata' || route === 'devicecmd' || route === 'querydata')) {
    /* read to the end so the device gets a clean reply; the content is dropped right here */
    const body = await req.text();
    if (body.length > MAX_BODY) return text('Payload too large', 413);
    const table = (url.searchParams.get('table') || route).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 20);
    await bump(store, { ...seen, lastKind: 'upload ' + table }, 'upload_' + table);
    return text('OK');
  }
  await bump(store, { ...seen, lastKind: 'other ' + route.slice(0, 20) }, 'other');
  return text('OK');
}
