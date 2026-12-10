/* Cognitive Systems biometric receiver: ZKTeco ADMS ("iClock" push protocol) core.
 * Platform-neutral: every handler takes (Request, { ip }, store, env, nowMs) and returns a Response, so the
 * Netlify functions are thin wrappers and the tests run with an in-memory store.
 *
 * Store keys (Netlify Blobs site store, strong consistency):
 *   devices/<SN>          device registry record (written by the admin API; devices.seed.mjs is the fallback)
 *   state/<SN>            last contact, firmware, learned IP, counters, rate-limit window
 *   secrets/<SN>          per-device secret the receiver generated to sign forwards (never displayed)
 *   events/<SN>/<hash>    one test attendance punch (device user ID, time, status, verify mode); hash = dedupe key
 *                         only for device user IDs listed in the device's allowedPins; other punches are counted, not stored
 *
 * Never stored: fingerprint templates, face / photo data, user names, operation-log content. Those tables are
 * never requested from the device (TransFlag = AttLog only) and are dropped unread if one arrives anyway. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { SEED_DEVICES } from '../devices.seed.mjs';

export const MAX_BODY = 256 * 1024;      // one upload batch; fingerprint / photo payloads are far larger and refused
export const RATE_PER_MIN = 120;         // per device, on top of Netlify's per-IP rate-limit rule
export const HEARTBEAT_SECS = 60;
export const MAX_EVENTS_PER_UPLOAD = 500;

export const DEVICE_DEFAULTS = {
  enabled: false,            // a device answers only after it is explicitly enabled
  mode: 'test',              // test = punches kept here only, never forwarded to a scheduler database
  tenant: null, branch: null, label: '',
  requireHttps: true,
  ipPolicy: 'learn',         // learn = pin the first public IP seen | pin = only allowedIps | off
  allowedIps: [],            // exact IPs or IPv4 CIDR blocks, e.g. '106.192.192.0/20' (mobile carriers rotate addresses)
  allowedPins: {},           // device user ID -> label; punches from any other ID are not stored (empty = none stored)
  tzOffsetMin: 330,          // device clock offset from UTC (India = +5:30)
  maxEventAgeHours: 72,      // replay window: older punches are acknowledged but not stored
  maxFutureMin: 10,
  forward: null              // { url, anonKeyEnv: 'DEMO_SUPABASE_ANON_KEY' } of a DEMO backend with biometric_checkin(); null = punches stay here
};
const EDITABLE = Object.keys(DEVICE_DEFAULTS);

const text = (body, status = 200) => new Response(body, {
  status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }
});
const json = (body, status = 200) => new Response(JSON.stringify(body, null, 2), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }
});
export const notFound = () => text('Not found', 404);

const validSn = sn => /^[A-Z0-9]{6,32}$/i.test(sn || '');
async function getJSON(store, key) { try { return (await store.get(key, { type: 'json' })) || null; } catch { return null; } }
const iso = ms => new Date(ms).toISOString();
const sha = s => createHash('sha256').update(s).digest('hex');

export async function getDevice(store, sn) {
  if (!validSn(sn)) return null;
  const rec = (await getJSON(store, 'devices/' + sn)) || SEED_DEVICES.find(d => d.sn === sn) || null;
  return rec ? { ...DEVICE_DEFAULTS, ...rec, sn } : null;
}
export async function listDevices(store) {
  const all = new Map(SEED_DEVICES.map(d => [d.sn, { ...DEVICE_DEFAULTS, ...d }]));
  try {
    const { blobs } = await store.list({ prefix: 'devices/' });
    for (const b of blobs) { const r = await getJSON(store, b.key); if (r && r.sn) all.set(r.sn, { ...DEVICE_DEFAULTS, ...r }); }
  } catch { /* seed only */ }
  return [...all.values()];
}

const ip4 = s => { const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s || ''); return m && m.slice(1).every(x => +x < 256) ? m.slice(1).reduce((a, x) => a * 256 + +x, 0) : null; };
export function ipAllowed(ip, list) {
  return list.some(e => {
    if (!e.includes('/')) return e === ip;
    const [base, bits] = e.split('/'), a = ip4(ip), b = ip4(base), n = +bits;
    if (a === null || b === null || !(n >= 8 && n <= 32)) return false;
    const size = 2 ** (32 - n); return Math.floor(a / size) === Math.floor(b / size);
  });
}
const STATUS = { 0: 'check-in', 1: 'check-out', 2: 'break-out', 3: 'break-in', 4: 'overtime-in', 5: 'overtime-out' };
const VERIFY = { 0: 'password', 1: 'fingerprint', 2: 'card', 3: 'password', 4: 'card', 15: 'face' };

function clientIp(req, ctx) { return (ctx && ctx.ip) || req.headers.get('x-nf-client-connection-ip') || ''; }
function overHttps(req, url) { return url.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https'; }

/* heartbeat INFO: "firmware,users,fingerprints,records,deviceIp,..." — counts and versions only */
export function parseInfo(info) {
  const p = String(info || '').split(',');
  if (p.length < 5) return null;
  return { firmware: p[0].slice(0, 48), users: +p[1] || 0, fingerprints: +p[2] || 0, records: +p[3] || 0, deviceIp: p[4].slice(0, 40) };
}

export function deviceOptions(sn) {
  return [
    'GET OPTION FROM: ' + sn,
    'ATTLOGStamp=None',
    'OPERLOGStamp=9999',            // never upload the operation log (user / enrolment records)
    'ATTPHOTOStamp=9999',           // never upload photos
    'ErrorDelay=60',
    'Delay=' + HEARTBEAT_SECS,
    'TransTimes=00:00;14:05',
    'TransInterval=1',
    'TransFlag=TransData AttLog',   // attendance punches only
    'Realtime=1',
    'Encrypt=None',
    'ServerVer=2.4.1',
    'PushProtVer=2.4.1',
    'PushOptionsFlag=1'
  ].join('\n') + '\n';
}

/* ATTLOG line: PIN \t YYYY-MM-DD HH:MM:SS \t status \t verify \t workcode ... */
export function parseAttlog(body, dev, nowMs) {
  const out = { events: [], old: 0, future: 0, bad: 0, over: 0 };
  const lines = String(body || '').split(/\r?\n/).filter(l => l.trim());
  lines.forEach((line, i) => {
    if (i >= MAX_EVENTS_PER_UPLOAD) { out.over++; return; }
    const f = line.split('\t').map(s => s.trim());
    const pin = f[0], time = f[1] || '';
    if (!/^[A-Za-z0-9]{1,24}$/.test(pin || '') || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time)) { out.bad++; return; }
    const utc = Date.parse(time.replace(' ', 'T') + 'Z') - dev.tzOffsetMin * 60000;
    if (!Number.isFinite(utc)) { out.bad++; return; }
    if (nowMs - utc > dev.maxEventAgeHours * 3600000) { out.old++; return; }
    if (utc - nowMs > dev.maxFutureMin * 60000) { out.future++; return; }
    out.events.push({ pin, time, status: (f[2] || '').slice(0, 4), verify: (f[3] || '').slice(0, 4), utc: iso(utc) });
  });
  return out;
}
export const eventKey = (sn, e) => sha([sn, e.pin, e.time, e.status, e.verify].join('|')).slice(0, 40);

/* Forward one fresh punch to the backend's biometric_checkin(). Returns its result code, or null on failure
   (the device is then told to retry, and the retry re-forwards because the stored event is still pending). */
/* The secret is created here and never leaves the receiver. Only its sha256 is written to the private function log,
   for an admin to provision in the backend (biometric_devices.secret_hash) before anything is accepted. */
export async function deviceSecret(store, sn) {
  const cur = await getJSON(store, 'secrets/' + sn);
  if (cur && cur.secret) return cur.secret;
  const secret = randomBytes(32).toString('hex');
  await store.setJSON('secrets/' + sn, { secret, createdAt: new Date().toISOString() });
  console.log('[secret] new forwarding secret for …' + String(sn).slice(-6) + ' sha256=' + sha(secret));
  return secret;
}
export async function forwardPunch(store, dev, key, e, fetchImpl, env = {}) {
  const f = dev.forward;
  const anonKey = f.anonKey || (f.anonKeyEnv === 'DEMO_SUPABASE_ANON_KEY' ? env.DEMO_SUPABASE_ANON_KEY : '');
  if (!anonKey) { console.log('[forward] no anon key configured'); return null; }
  try {
    const res = await fetchImpl(f.url.replace(/\/+$/, '') + '/rest/v1/rpc/biometric_checkin', {
      method: 'POST',
      headers: { apikey: anonKey, Authorization: 'Bearer ' + anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_sn: dev.sn, p_secret: await deviceSecret(store, dev.sn), p_event_key: key, p_pin: e.pin, p_punched_at: e.utc }),
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) { console.log('[forward] HTTP ' + res.status); return null; }
    const out = await res.json();
    if (out === 'unauthorized') { console.log('[forward] backend refused the device secret (hash not provisioned?)'); return null; }
    return typeof out === 'string' ? out.slice(0, 30) : null;
  } catch (err) { console.log('[forward] failed ' + (err && err.name)); return null; }
}
const validForward = f => f === null || (f && typeof f === 'object' && /^https:\/\/[a-z0-9]{10,40}\.supabase\.co\/?$/.test(f.url || '') &&
  ((typeof f.anonKey === 'string' && f.anonKey.length > 20 && f.anonKey.length < 1000) || f.anonKeyEnv === 'DEMO_SUPABASE_ANON_KEY'));

/* ------------------------------------------------------------------ /iclock/* */
export async function handleIclock(req, ctx, store, env = {}, nowMs = Date.now()) {
  const url = new URL(req.url);
  const sn = (url.searchParams.get('SN') || '').trim();
  const route = url.pathname.replace(/\/+$/, '').split('/').pop().toLowerCase();
  const ip = clientIp(req, ctx);
  const dev = await getDevice(store, sn);
  if (!dev || !dev.enabled) { console.log('[iclock] unknown or disabled device refused ip=' + ip); return notFound(); }

  const st = (await getJSON(store, 'state/' + sn)) || {};
  const bump = (k, n = 1) => { st.counts = st.counts || {}; st.counts[k] = (st.counts[k] || 0) + n; };
  const save = async () => { try { await store.setJSON('state/' + sn, st); } catch { /* status is best effort */ } };
  const refuse = async (why, res = notFound()) => {
    st.refused = st.refused || {}; st.refused[why] = (st.refused[why] || 0) + 1; st.lastRefused = { at: iso(nowMs), why };
    console.log('[iclock] refused ' + why + ' ' + route + ' ip=' + ip);    // function log only (private), not the status page
    await save(); return res;
  };

  if (dev.requireHttps && !overHttps(req, url)) return refuse('not_https');
  if (dev.allowedIps.length) { if (!ipAllowed(ip, dev.allowedIps)) return refuse('ip_not_allowed'); }
  else if (dev.ipPolicy === 'pin') return refuse('ip_not_allowed');
  else if (dev.ipPolicy === 'learn') {
    if (st.learnedIp && st.learnedIp !== ip) return refuse('ip_changed');
    if (!st.learnedIp && ip) st.learnedIp = ip;
  }
  const win = Math.floor(nowMs / 60000);
  st.rl = st.rl && st.rl.w === win ? { w: win, n: st.rl.n + 1 } : { w: win, n: 1 };
  if (st.rl.n > RATE_PER_MIN) return refuse('rate_limited', text('Too many requests', 429));
  if (Number(req.headers.get('content-length') || 0) > MAX_BODY) return refuse('too_large', text('Payload too large', 413));

  st.lastSeen = iso(nowMs); st.https = overHttps(req, url); st.lastRoute = route;
  console.log('[iclock] ' + req.method + ' ' + route + ' table=' + (url.searchParams.get('table') || '-') + ' sn=' + sn);

  if (req.method === 'GET' && (route === 'cdata' || route === 'push')) {
    st.handshakeAt = st.lastSeen; bump('handshake');
    const ua = req.headers.get('user-agent') || '';
    st.caps = { ...(st.caps || {}), pushver: (url.searchParams.get('pushver') || '').slice(0, 20) || null, userAgent: ua.slice(0, 80),
      authorizationHeader: req.headers.has('authorization'), cookie: req.headers.has('cookie'),
      query: [...url.searchParams.keys()].slice(0, 20),
      headers: [...req.headers.keys()].filter(h => !/^(x-nf-|x-forwarded-|x-country|x-language|x-nf)/.test(h)).slice(0, 30) };
    await save(); return text(deviceOptions(sn));
  }
  if (req.method === 'GET' && route === 'getrequest') {
    const info = parseInfo(url.searchParams.get('INFO')); if (info) st.info = info;
    bump('heartbeat'); await save(); return text('OK');
  }
  if (req.method === 'GET' && route === 'ping') { bump('ping'); await save(); return text('OK'); }
  if (req.method === 'POST' && route === 'registry') {
    st.registryCode = st.registryCode || randomBytes(8).toString('hex');
    st.caps = { ...(st.caps || {}), registry: true }; bump('registry'); await save();
    return text('RegistryCode=' + st.registryCode);
  }
  if (req.method === 'POST' && (route === 'cdata' || route === 'devicecmd' || route === 'querydata')) {
    const body = await req.text();
    if (body.length > MAX_BODY) return refuse('too_large', text('Payload too large', 413));
    const table = (url.searchParams.get('table') || route).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 20);
    if (route === 'cdata' && table === 'ATTLOG') {
      const r = parseAttlog(body, dev, nowMs);
      let fresh = 0, dup = 0, other = 0, fwdFailed = 0;
      const fetchImpl = env.fetch || globalThis.fetch;
      for (const e of r.events) {
        if (!Object.prototype.hasOwnProperty.call(dev.allowedPins || {}, e.pin)) { other++; continue; }
        const hash = eventKey(sn, e), key = 'events/' + sn + '/' + hash;
        let rec = await getJSON(store, key);
        if (rec) dup++;
        else {
          rec = { ...e, sn, tenant: dev.tenant, branch: dev.branch, mode: dev.mode, receivedAt: iso(nowMs), fwd: dev.forward ? 'pending' : null };
          await store.setJSON(key, rec); fresh++;
        }
        // only punches stored while forwarding is on are ever sent (older test punches have fwd = null)
        if (dev.forward && rec.fwd === 'pending') {
          const out = await forwardPunch(store, dev, hash, e, fetchImpl, env);
          if (out) { rec.fwd = out; rec.fwdAt = iso(nowMs); await store.setJSON(key, rec); bump('fwd_' + out.replace(/[^a-z_]/g, '')); }
          else { fwdFailed++; bump('fwd_failed'); }
        }
      }
      bump('events_new', fresh); bump('events_duplicate', dup); bump('events_too_old', r.old);
      bump('events_future', r.future); bump('events_malformed', r.bad + r.over); bump('events_pin_not_allowed', other);
      st.lastEventAt = fresh ? iso(nowMs) : st.lastEventAt;
      await save();
      if (fwdFailed) return text('Backend unavailable, retry', 503);    // the device resends; stored events stay pending
      return text('OK: ' + (fresh + dup + other + r.old + r.future + r.bad));
    }
    bump('dropped_' + table.toLowerCase()); await save();   // content discarded unread
    return text('OK');
  }
  bump('other'); await save(); return text('OK');
}

/* ------------------------------------------------------------------ /status */
function tokenOk(req, url, env) {
  const want = String(env.RECEIVER_ADMIN_TOKEN || '');
  if (want.length < 24) return false;
  // header only: a token in the query string would be written to Netlify's request log
  const got = String((req.headers.get('authorization') || '').replace(/^Bearer\s+/i, ''));
  const a = Buffer.from(sha(got)), b = Buffer.from(sha(want));
  return timingSafeEqual(a, b);
}
async function recentEvents(store, d, max = 20) {
  let keys = [];
  try { keys = (await store.list({ prefix: 'events/' + d.sn + '/' })).blobs.map(b => b.key).slice(0, 300); } catch { return ['    (could not list)']; }
  const ev = (await Promise.all(keys.map(k => getJSON(store, k)))).filter(Boolean).sort((a, b) => (b.utc || '').localeCompare(a.utc || '')).slice(0, max);
  return ev.map(e => '    ' + e.time + '   ID ' + e.pin + ' ' + ((d.allowedPins || {})[e.pin] || '(not a test user)') + '   ' +
    (STATUS[e.status] || 'status ' + e.status) + ', ' + (VERIFY[e.verify] || 'verify ' + e.verify) + (e.fwd ? '   -> ' + e.fwd : ''));
}
const mask = sn => '…' + String(sn).slice(-6);

export async function handleStatus(req, ctx, store, env = {}, nowMs = Date.now()) {
  const url = new URL(req.url);
  const detail = tokenOk(req, url, env);
  const out = [];
  for (const d of await listDevices(store)) {
    if (d.enabled && d.forward) await deviceSecret(store, d.sn);      // so its hash is in the log before the first punch
    const st = (await getJSON(store, 'state/' + d.sn)) || {};
    const ago = st.lastSeen ? Math.round((nowMs - Date.parse(st.lastSeen)) / 1000) : null;
    const state = !d.enabled ? 'DISABLED' : ago === null ? 'NOT CONNECTED YET'
      : ago <= HEARTBEAT_SECS * 3 ? 'CONNECTED' : 'LAST SEEN ' + Math.round(ago / 60) + ' min ago';
    const c = st.counts || {};
    out.push([
      state + '   ' + (d.label || '') + '  [' + (d.tenant || '-') + ' / ' + (d.branch || '-') + ']',
      '  Device:        ' + (detail ? d.sn : mask(d.sn)) + '  mode=' + d.mode,
      '  Last contact:  ' + (st.lastSeen ? st.lastSeen + ' (' + ago + ' s ago, ' + (st.lastRoute || '-') + ')' : '-'),
      '  Handshake:     ' + (st.handshakeAt || 'not yet'),
      '  HTTPS:         ' + (st.https === undefined ? '-' : st.https ? 'yes' : 'NO'),
      '  Firmware:      ' + ((st.info && st.info.firmware) || 'not reported yet') + '   push version: ' + ((st.caps && st.caps.pushver) || '-'),
      '  Heartbeats:    ' + (c.heartbeat || 0) + '   handshakes: ' + (c.handshake || 0),
      '  Test punches:  new ' + (c.events_new || 0) + ', duplicate ' + (c.events_duplicate || 0) + ', too old ' + (c.events_too_old || 0) +
        ', future ' + (c.events_future || 0) + ', malformed ' + (c.events_malformed || 0) + ', not a test user ' + (c.events_pin_not_allowed || 0),
      '  Forwarding:    ' + (d.forward ? 'on (' + (Object.entries(c).filter(([k]) => k.startsWith('fwd_')).map(([k, v]) => k.slice(4) + '=' + v).join(', ') || 'nothing sent yet') + ')' : 'off'),
      '  Refused:       ' + (Object.entries(st.refused || {}).map(([k, v]) => k + '=' + v).join(', ') || 'none'),
      ...(detail ? [
                    '  Test users:    ' + (Object.entries(d.allowedPins || {}).map(([p, l]) => p + ' ' + l).join(', ') || 'none (no punches stored)'),
                    '  Stored test punches (newest first, device time):',
                    ...(await recentEvents(store, d).then(ev => ev.length ? ev : ['    none yet'])),'  Pinned IP:     ' + (d.allowedIps.join(', ') || st.learnedIp || '-') + ' (' + d.ipPolicy + ')',
                    '  Capabilities:  ' + JSON.stringify(st.caps || {}),
                    '  Dropped:       ' + (Object.entries(c).filter(([k]) => k.startsWith('dropped_')).map(([k, v]) => k.slice(8) + '=' + v).join(', ') || 'none')] : [])
    ].join('\n'));
  }
  return text('Cognitive Systems biometric receiver\nChecked ' + iso(nowMs) + '\n\n' + (out.join('\n\n') || 'No devices registered.') + '\n' +
    (detail ? '' : '\nConnectivity only. Individual attendance records need the admin token (Authorization header).\n'));
}

/* ------------------------------------------------------------------ /admin/devices  (off until RECEIVER_ADMIN_TOKEN is set) */
export async function handleAdmin(req, ctx, store, env = {}, nowMs = Date.now()) {
  const url = new URL(req.url);
  if (!tokenOk(req, url, env)) return notFound();
  const parts = url.pathname.replace(/\/+$/, '').split('/').slice(3);       // ['', 'admin', 'devices', SN?, action?]
  const sn = parts[0] || '', action = parts[1] || '';
  if (req.method === 'GET' && !sn) return json(await listDevices(store));
  if (!validSn(sn)) return json({ error: 'bad serial' }, 400);
  if (req.method === 'POST' && action === 'reset-ip') {
    const st = (await getJSON(store, 'state/' + sn)) || {}; delete st.learnedIp;
    await store.setJSON('state/' + sn, st); return json({ ok: true });
  }
  if (req.method === 'PUT' && !action) {
    let body; try { body = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
    const cur = (await getJSON(store, 'devices/' + sn)) || SEED_DEVICES.find(d => d.sn === sn) || {};
    const rec = { ...DEVICE_DEFAULTS, ...cur, sn };
    for (const k of EDITABLE) if (body[k] !== undefined) rec[k] = body[k];
    if (typeof rec.enabled !== 'boolean' || !['test', 'live'].includes(rec.mode) || !['learn', 'pin', 'off'].includes(rec.ipPolicy) ||
        !Array.isArray(rec.allowedIps) || rec.allowedIps.some(x => typeof x !== 'string' || x.length > 45) ||
        !rec.allowedPins || typeof rec.allowedPins !== 'object' || Array.isArray(rec.allowedPins) ||
        Object.entries(rec.allowedPins).some(([p, l]) => !/^[A-Za-z0-9]{1,24}$/.test(p) || typeof l !== 'string' || l.length > 40) ||
        !validForward(rec.forward)) return json({ error: 'invalid field' }, 400);
    rec.updatedAt = iso(nowMs);
    await store.setJSON('devices/' + sn, rec); return json(rec);
  }
  return json({ error: 'not supported' }, 405);
}
