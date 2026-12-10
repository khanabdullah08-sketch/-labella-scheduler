/* Cognitive Systems biometric receiver: ZKTeco ADMS ("iClock" push protocol) core.
 * Platform-neutral: every handler takes (Request, { ip }, store, env, nowMs) and returns a Response, so the
 * Netlify functions are thin wrappers and the tests run with an in-memory store.
 *
 * Store keys (Netlify Blobs site store, strong consistency):
 *   devices/<SN>             device registry record (admin API; devices.seed.mjs is the fallback)
 *   state/<SN>               last contact, firmware, network history, counters, rate-limit window (private)
 *   secrets/<SN>             per-device secret used to sign forwards (never displayed)
 *   events/<SN>/<hash>       one attendance punch (device user ID, time, status, verify mode); hash = dedupe key
 *   pending/<SN>/<hash>      marker: punch stored but not yet accepted by the database (retried by the monitor)
 *   health/<SN>              monitor result: state, since, 5-minute slot history, alert state
 *   cmd/<SN>/<id>            remote command (queued -> sent -> done / failed / expired)
 *   audit/<SN>/<ts>-<n>      admin actions and command results
 *   monitor/last-run         monitor self-health
 *
 * Durability: a punch is acknowledged to the machine only after it is stored here (durable, strongly consistent).
 * Delivery to the database is then attempted at once and retried by the scheduled monitor until the database has
 * accepted it; the database decides what each punch may do (idempotent by event key).
 *
 * Never stored: fingerprint templates, face / photo data, user names, operation-log content. Those tables are
 * never requested from the device (TransFlag = AttLog only) and are dropped unread if one arrives anyway. */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { SEED_DEVICES } from '../devices.seed.mjs';

export const MAX_BODY = 256 * 1024;      // one upload batch; fingerprint / photo payloads are far larger and refused
export const RATE_PER_MIN = 120;         // per device, on top of Netlify's per-IP rate-limit rule
export const HEARTBEAT_SECS = 60;        // requested interval; measured on the K40 Pro: 60-70 s
export const ONLINE_MAX_S = 150;         // ~2 missed heartbeats
export const OFFLINE_AFTER_S = 300;      // 5 minutes without any contact
export const MAX_EVENTS_PER_UPLOAD = 500;
export const MONITOR_EVERY_MIN = 5;
export const SLOT_DAYS = 8;              // health history kept: 8 days of 5-minute slots
const ALERT_BAD = ['offline', 'rejected', 'forwarding_failed'];
const COMMANDS = ['INFO', 'CHECK', 'REBOOT', 'ATTLOG_RESYNC'];   // verified-safe set; no firmware, reset, delete or template commands

export const DEVICE_DEFAULTS = {
  enabled: false,            // a device answers only after it is explicitly enabled
  mode: 'test',              // test = only allowedPins are stored; live = every staff ID is stored and forwarded
  tenant: null, branch: null, label: '',
  requireHttps: true,
  ipPolicy: 'learn',         // learn = pin the first public IP seen | pin = only allowedIps | off
  allowedIps: [],            // exact IPs or IPv4 CIDR blocks
  allowedPins: {},           // test mode: device user ID -> label; other IDs are counted, not stored
  tzOffsetMin: 330,          // device clock offset from UTC (India = +5:30)
  maxFutureMin: 10,          // punches further ahead are still stored, but counted as clock drift
  opHours: null,             // { open: 600, close: 1320 } local minutes: uptime is measured and alerts raised only inside;
                             // remote restart is refused inside these hours
  allowCommands: [],         // remote commands this machine may receive; add one only after it was verified on the demo machine
  forward: null              // { url: 'https://<ref>.supabase.co', anonKeyEnv: '<NAME>_ANON_KEY' } of the branch's database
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
async function del(store, key) { try { await store.delete(key); } catch { /* best effort */ } }
async function keys(store, prefix, max = 1000) { try { return (await store.list({ prefix })).blobs.map(b => b.key).slice(0, max); } catch { return []; } }
const iso = ms => new Date(ms).toISOString();
const sha = s => createHash('sha256').update(s).digest('hex');
const mask = sn => '…' + String(sn).slice(-6);
async function audit(store, sn, nowMs, action, detail = {}) {
  try { await store.setJSON('audit/' + sn + '/' + iso(nowMs) + '-' + randomInt(1e6), { at: iso(nowMs), action, ...detail }); } catch { /* */ }
}

export async function getDevice(store, sn) {
  if (!validSn(sn)) return null;
  const rec = (await getJSON(store, 'devices/' + sn)) || SEED_DEVICES.find(d => d.sn === sn) || null;
  return rec ? { ...DEVICE_DEFAULTS, ...rec, sn } : null;
}
export async function listDevices(store) {
  const all = new Map(SEED_DEVICES.map(d => [d.sn, { ...DEVICE_DEFAULTS, ...d }]));
  for (const k of await keys(store, 'devices/')) { const r = await getJSON(store, k); if (r && r.sn) all.set(r.sn, { ...DEVICE_DEFAULTS, ...r }); }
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
const localMin = (ms, tz) => { const d = new Date(ms + tz * 60000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
export const inHours = (dev, ms) => !!(dev.opHours && Number.isFinite(dev.opHours.open) && Number.isFinite(dev.opHours.close) &&
  (m => m >= dev.opHours.open && m < dev.opHours.close)(localMin(ms, dev.tzOffsetMin)));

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

/* ATTLOG line: PIN \t YYYY-MM-DD HH:MM:SS \t status \t verify \t workcode ...
   Every well-formed line is kept (old and clock-drifted punches too): the database decides what they may do. */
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
    if (nowMs - utc > 72 * 3600000) out.old++;
    if (utc - nowMs > dev.maxFutureMin * 60000) out.future++;
    out.events.push({ pin, time, status: (f[2] || '').slice(0, 4), verify: (f[3] || '').slice(0, 4), utc: iso(utc) });
  });
  return out;
}
export const eventKey = (sn, e) => sha([sn, e.pin, e.time, e.status, e.verify].join('|')).slice(0, 40);

/* The secret is created here and never leaves the receiver. Only its sha256 is written to the private function log,
   for an admin to provision in the branch database (biometric_set_device_secret) before anything is accepted. */
export async function deviceSecret(store, sn) {
  const cur = await getJSON(store, 'secrets/' + sn);
  if (cur && cur.secret) return cur.secret;
  const secret = randomBytes(32).toString('hex');
  await store.setJSON('secrets/' + sn, { secret, createdAt: new Date().toISOString() });
  console.log('[secret] new forwarding secret for …' + String(sn).slice(-6) + ' sha256=' + sha(secret));
  return secret;
}
const ANON_ENV = /^[A-Z][A-Z0-9_]{1,40}_ANON_KEY$/;
async function rpc(store, dev, fn, args, fetchImpl, env) {
  const f = dev.forward;
  const anonKey = f.anonKey || (ANON_ENV.test(f.anonKeyEnv || '') ? env[f.anonKeyEnv] : '');
  if (!anonKey) { console.log('[forward] no anon key configured'); return { ok: false, why: 'no_key' }; }
  try {
    const res = await fetchImpl(f.url.replace(/\/+$/, '') + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { apikey: anonKey, Authorization: 'Bearer ' + anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_sn: dev.sn, p_secret: await deviceSecret(store, dev.sn), ...args }),
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) { console.log('[forward] ' + fn + ' HTTP ' + res.status); return { ok: false, why: 'http_' + res.status }; }
    const out = await res.json();
    if (out === 'unauthorized') { console.log('[forward] database refused the device secret (not provisioned?)'); return { ok: false, why: 'unauthorized' }; }
    return typeof out === 'string' ? { ok: true, out: out.slice(0, 30) } : { ok: false, why: 'bad_reply' };
  } catch (err) { console.log('[forward] ' + fn + ' failed ' + (err && err.name)); return { ok: false, why: 'network' }; }
}
export async function forwardPunch(store, dev, key, e, fetchImpl, env = {}) {
  const r = await rpc(store, dev, 'biometric_checkin', { p_event_key: key, p_pin: e.pin, p_punched_at: e.utc }, fetchImpl, env);
  return r.ok ? r.out : null;
}
const validForward = f => f === null || (f && typeof f === 'object' && /^https:\/\/[a-z0-9]{10,40}\.supabase\.co\/?$/.test(f.url || '') &&
  ((typeof f.anonKey === 'string' && f.anonKey.length > 20 && f.anonKey.length < 1000) || ANON_ENV.test(f.anonKeyEnv || '')));
const validHours = h => h === null || (h && Number.isInteger(h.open) && Number.isInteger(h.close) && h.open >= 0 && h.close <= 1440 && h.open < h.close);

/* deliver one stored punch; updates the event and its pending marker */
async function deliver(store, dev, key, rec, fetchImpl, env, nowMs, st) {
  const hash = key.split('/').pop();
  const r = await rpc(store, dev, 'biometric_checkin', { p_event_key: hash, p_pin: rec.pin, p_punched_at: rec.utc }, fetchImpl, env);
  rec.attempts = (rec.attempts || 0) + 1; rec.lastAttemptAt = iso(nowMs);
  if (r.ok) {
    rec.fwd = r.out; rec.fwdAt = iso(nowMs); delete rec.lastError;
    await store.setJSON(key, rec); await del(store, 'pending/' + dev.sn + '/' + hash);
    if (st) { st.lastForwardOkAt = iso(nowMs); bumpOn(st, 'fwd_' + r.out.replace(/[^a-z_]/g, '')); }
    return true;
  }
  rec.lastError = r.why; await store.setJSON(key, rec);
  if (st) { st.lastForwardFailAt = iso(nowMs); st.lastForwardError = r.why; bumpOn(st, 'fwd_failed'); }
  return false;
}
const bumpOn = (st, k, n = 1) => { st.counts = st.counts || {}; st.counts[k] = (st.counts[k] || 0) + n; };

/* ------------------------------------------------------------------ /iclock/* */
export async function handleIclock(req, ctx, store, env = {}, nowMs = Date.now()) {
  const url = new URL(req.url);
  const sn = (url.searchParams.get('SN') || '').trim();
  const route = url.pathname.replace(/\/+$/, '').split('/').pop().toLowerCase();
  const ip = clientIp(req, ctx);
  const dev = await getDevice(store, sn);
  if (!dev || !dev.enabled) { console.log('[iclock] unknown or disabled device refused'); return notFound(); }

  const st = (await getJSON(store, 'state/' + sn)) || {};
  const bump = (k, n = 1) => bumpOn(st, k, n);
  const save = async () => { try { await store.setJSON('state/' + sn, st); } catch { /* status is best effort */ } };
  const refuse = async (why, res = notFound()) => {
    st.refused = st.refused || {}; st.refused[why] = (st.refused[why] || 0) + 1;
    st.lastRefused = { at: iso(nowMs), why, route };
    if (why === 'ip_not_allowed' || why === 'ip_changed') st.lastRefusedIp = ip;     // private: lets an admin approve it remotely
    console.log('[iclock] refused ' + why + ' ' + route + ' …' + sn.slice(-6));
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

  // network and connectivity history (private)
  if (st.lastSeen) {
    const gap = Math.round((nowMs - Date.parse(st.lastSeen)) / 1000);
    if (gap > ONLINE_MAX_S) { st.gaps = [...(st.gaps || []), { at: iso(nowMs), s: gap }].slice(-50); bump('reconnects'); }
  }
  if (ip && st.lastIp !== ip) { st.ipHistory = [...(st.ipHistory || []), { ip, from: iso(nowMs) }].slice(-20); if (st.lastIp) bump('ip_changes'); st.lastIp = ip; }
  st.lastSeen = iso(nowMs); st.https = overHttps(req, url); st.lastRoute = route;
  console.log('[iclock] ' + req.method + ' ' + route + ' table=' + (url.searchParams.get('table') || '-') + ' …' + sn.slice(-6));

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
    const info = parseInfo(url.searchParams.get('INFO'));
    if (info) {
      if (st.info && st.info.firmware && st.info.firmware !== info.firmware) st.fwHistory = [...(st.fwHistory || []), { from: st.info.firmware, to: info.firmware, at: iso(nowMs) }].slice(-10);
      st.info = info;
    }
    st.lastHeartbeatAt = iso(nowMs); bump('heartbeat');
    const line = await nextCommand(store, sn, nowMs);
    await save(); return text(line || 'OK');
  }
  if (req.method === 'GET' && route === 'ping') { bump('ping'); await save(); return text('OK'); }
  if (req.method === 'POST' && route === 'registry') {
    st.registryCode = st.registryCode || randomBytes(8).toString('hex');
    st.caps = { ...(st.caps || {}), registry: true }; bump('registry'); await save();
    return text('RegistryCode=' + st.registryCode);
  }
  if (req.method === 'POST' && route === 'devicecmd') {
    const body = await req.text();
    if (body.length > MAX_BODY) return refuse('too_large', text('Payload too large', 413));
    await ackCommands(store, sn, body, nowMs, st); bump('command_replies'); await save();
    return text('OK');
  }
  if (req.method === 'POST' && (route === 'cdata' || route === 'querydata')) {
    const body = await req.text();
    if (body.length > MAX_BODY) return refuse('too_large', text('Payload too large', 413));
    const table = (url.searchParams.get('table') || route).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 20);
    if (table === 'ATTLOG') {
      const r = parseAttlog(body, dev, nowMs);
      let fresh = 0, dup = 0, other = 0;
      const fetchImpl = env.fetch || globalThis.fetch;
      try {
        for (const e of r.events) {
          if (dev.mode !== 'live' && !Object.prototype.hasOwnProperty.call(dev.allowedPins || {}, e.pin)) { other++; continue; }
          const hash = eventKey(sn, e), key = 'events/' + sn + '/' + hash;
          let rec = await getJSON(store, key);
          if (rec) dup++;
          else {
            rec = { ...e, sn, tenant: dev.tenant, branch: dev.branch, mode: dev.mode, receivedAt: iso(nowMs), fwd: dev.forward ? 'pending' : null };
            await store.setJSON(key, rec); fresh++;
            if (rec.fwd === 'pending') await store.setJSON('pending/' + sn + '/' + hash, { at: iso(nowMs) });
          }
          if (rec.fwd === 'pending' && dev.forward) await deliver(store, dev, key, rec, fetchImpl, env, nowMs, st);
        }
      } catch (err) {
        // storage failed: do NOT acknowledge, the machine keeps the punches and resends them
        console.log('[iclock] store failed ' + (err && err.name)); bump('store_failed'); await save();
        return text('Storage unavailable, retry', 503);
      }
      bump('events_new', fresh); bump('events_duplicate', dup); bump('events_too_old', r.old);
      bump('events_future', r.future); bump('events_malformed', r.bad + r.over); bump('events_pin_not_allowed', other);
      if (fresh) st.lastEventAt = iso(nowMs);
      await save();
      return text('OK: ' + (fresh + dup + other + r.bad));        // durably accepted (delivery retried by the monitor)
    }
    bump('dropped_' + table.toLowerCase()); await save();   // content discarded unread
    return text('OK');
  }
  bump('other'); await save(); return text('OK');
}

/* ------------------------------------------------------------------ remote commands */
const cmdLine = c => c.command === 'ATTLOG_RESYNC' ? 'DATA QUERY ATTLOG StartTime=' + c.from + '\tEndTime=' + c.to : c.command;
async function nextCommand(store, sn, nowMs) {
  const list = (await Promise.all((await keys(store, 'cmd/' + sn + '/', 200)).map(k => getJSON(store, k)))).filter(Boolean)
    .filter(c => c.status === 'queued').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const c of list) {
    if (Date.parse(c.expiresAt) <= nowMs) { c.status = 'expired'; await store.setJSON('cmd/' + sn + '/' + c.id, c); await audit(store, sn, nowMs, 'command_expired', { id: c.id, command: c.command }); continue; }
    c.status = 'sent'; c.sentAt = iso(nowMs); await store.setJSON('cmd/' + sn + '/' + c.id, c);
    return 'C:' + c.id + ':' + cmdLine(c);
  }
  return null;
}
const INFO_KEYS = /^(~?DeviceName|FWVersion|FirmVer|PushVersion|UserCount|FPCount|TransactionCount|FaceCount|MaxAttLogCount|MaxUserCount|MaxFingerCount|~ZKFPVersion|IPAddress|MAC|NetMask|GATEIPAddress|DNS|Platform|~SerialNumber)$/i;
async function ackCommands(store, sn, body, nowMs, st) {
  const lines = String(body).split(/\r?\n/);
  let cur = null;
  for (const line of lines) {
    const m = /^ID=(\d{1,10})&Return=(-?\d{1,6})&CMD=([A-Z ]{1,20})/i.exec(line.trim());
    if (m) {
      cur = await getJSON(store, 'cmd/' + sn + '/' + m[1]);
      if (!cur || cur.status !== 'sent') { cur = null; bumpOn(st, 'command_replies_ignored'); continue; }   // unknown, replayed or late
      cur.status = +m[2] === 0 ? 'done' : 'failed'; cur.returnCode = +m[2]; cur.ackAt = iso(nowMs);
      await store.setJSON('cmd/' + sn + '/' + cur.id, cur);
      await audit(store, sn, nowMs, 'command_' + cur.status, { id: cur.id, command: cur.command, returnCode: cur.returnCode });
      continue;
    }
    const kv = /^([~A-Za-z]+)=(.{0,80})$/.exec(line.trim());
    if (cur && cur.command === 'INFO' && kv && INFO_KEYS.test(kv[1])) { st.deviceInfo = { ...(st.deviceInfo || {}), [kv[1].replace('~', '')]: kv[2], at: iso(nowMs) }; }
  }
}

/* ------------------------------------------------------------------ health + monitor */
export function computeHealth(dev, st, pending, nowMs) {
  if (!dev.enabled) return { state: 'disabled', why: 'device disabled' };
  if (!st.lastSeen) return { state: 'offline', why: 'never connected' };
  const ago = Math.round((nowMs - Date.parse(st.lastSeen)) / 1000);
  if (st.lastRefused && Date.parse(st.lastRefused.at) > Date.parse(st.lastSeen)) return { state: 'rejected', why: 'connected but rejected: ' + st.lastRefused.why };
  if (ago > OFFLINE_AFTER_S) return { state: 'offline', why: 'no contact for ' + Math.round(ago / 60) + ' min' };
  if (pending.count && pending.oldestAgeS > 600 && st.lastForwardFailAt && (!st.lastForwardOkAt || st.lastForwardFailAt > st.lastForwardOkAt))
    return { state: 'forwarding_failed', why: pending.count + ' punch(es) not accepted by the database: ' + (st.lastForwardError || 'error') };
  if (pending.count) return { state: 'delayed', why: pending.count + ' punch(es) waiting for delivery' };
  const recentGaps = (st.gaps || []).filter(g => nowMs - Date.parse(g.at) < 3600000).length;
  if (ago > ONLINE_MAX_S) return { state: 'unstable', why: 'heartbeat late: last contact ' + ago + ' s ago' };
  if (recentGaps >= 2) return { state: 'unstable', why: recentGaps + ' reconnects in the last hour' };
  return { state: 'online', why: 'heartbeat ' + ago + ' s ago' };
}
async function pendingInfo(store, sn, nowMs) {
  const ks = await keys(store, 'pending/' + sn + '/', 500);
  let oldest = nowMs;
  for (const k of ks.slice(0, 50)) { const p = await getJSON(store, k); if (p && p.at) oldest = Math.min(oldest, Date.parse(p.at)); }
  return { count: ks.length, oldestAgeS: Math.round((nowMs - oldest) / 1000), keys: ks };
}
async function notify(env, fetchImpl, msg) {
  console.log('[alert] ' + msg);
  if (!/^https:\/\//.test(env.ALERT_WEBHOOK_URL || '')) return false;
  try { const r = await fetchImpl(env.ALERT_WEBHOOK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: msg }), signal: AbortSignal.timeout(6000) }); return r.ok; }
  catch { return false; }
}
const SLOTS = SLOT_DAYS * 24 * 60 / MONITOR_EVERY_MIN;
const slotOf = ms => Math.floor(ms / (MONITOR_EVERY_MIN * 60000));

/* runs every 5 minutes (netlify/functions/monitor.mjs): retries pending punches, classifies every device, keeps the
   history, raises deduplicated alerts with escalation and recovery notices, and reports the state to the branch database */
export async function runMonitor(store, env = {}, nowMs = Date.now()) {
  const fetchImpl = env.fetch || globalThis.fetch;
  const summary = { at: iso(nowMs), devices: 0, retried: 0, delivered: 0, alerts: 0 };
  for (const dev of (await listDevices(store)).filter(d => d.enabled)) {
    summary.devices++;
    const sn = dev.sn, st = (await getJSON(store, 'state/' + sn)) || {};
    let pend = await pendingInfo(store, sn, nowMs);
    // 1. retry delivery with backoff (1, 2, 4 ... 60 min)
    if (dev.forward) for (const k of pend.keys.slice(0, 50)) {
      const ek = 'events/' + sn + '/' + k.split('/').pop(), rec = await getJSON(store, ek);
      if (!rec) { await del(store, k); continue; }
      if (rec.fwd !== 'pending') { await del(store, k); continue; }
      const wait = Math.min(60, 2 ** Math.max(0, (rec.attempts || 0) - 1)) * 60000;
      if (rec.lastAttemptAt && nowMs - Date.parse(rec.lastAttemptAt) < wait) continue;
      summary.retried++; if (await deliver(store, dev, ek, rec, fetchImpl, env, nowMs, st)) summary.delivered++;
    }
    if (summary.retried) { try { await store.setJSON('state/' + sn, st); } catch { /* */ } pend = await pendingInfo(store, sn, nowMs); }
    // 2. classify and keep history
    const h = computeHealth(dev, st, pend, nowMs);
    const hr = (await getJSON(store, 'health/' + sn)) || { slots: {}, alert: null };
    if (hr.state !== h.state) { hr.since = iso(nowMs); hr.transitions = [...(hr.transitions || []), { at: iso(nowMs), from: hr.state || null, to: h.state, why: h.why }].slice(-100); }
    hr.state = h.state; hr.why = h.why; hr.checkedAt = iso(nowMs); hr.pending = pend.count;
    const s = slotOf(nowMs);
    hr.slots[s] = h.state === 'online' || h.state === 'delayed' || h.state === 'unstable' ? 1 : 0;
    hr.slots[s + ':h'] = inHours(dev, nowMs) ? 1 : 0;
    for (const k of Object.keys(hr.slots)) if (parseInt(k, 10) < s - SLOTS) delete hr.slots[k];
    const inside = Object.keys(hr.slots).filter(k => !k.includes(':') && hr.slots[k + ':h']);
    hr.uptimeOpHoursPct = inside.length ? Math.round(1000 * inside.filter(k => hr.slots[k]).length / inside.length) / 10 : null;
    // 3. alerts: raise after 2 consecutive bad checks (10 min) inside branch hours, repeat after 1 h, then every 6 h; recovery notice
    const bad = ALERT_BAD.includes(h.state) && (!dev.opHours || inHours(dev, nowMs));
    const a = hr.alert || { badChecks: 0 };
    if (bad) {
      a.badChecks++;
      const since = a.sentAt ? nowMs - Date.parse(a.sentAt) : null;
      const due = a.badChecks >= 2 && (!a.sentAt || (a.level === 1 && since >= 3600000) || (a.level >= 2 && since >= 6 * 3600000));
      if (due) {
        a.level = (a.level || 0) + 1; a.sentAt = iso(nowMs); a.state = h.state; summary.alerts++;
        a.delivered = await notify(env, fetchImpl, (a.level > 1 ? '[REMINDER ' + a.level + '] ' : '') + 'Fingerprint machine ' + (dev.label || mask(sn)) +
          ' [' + (dev.tenant || '-') + ' / ' + (dev.branch || '-') + ']: ' + h.state.toUpperCase() + ' - ' + h.why + '. Manual check-in remains available.');
        hr.alerts = [...(hr.alerts || []), { at: iso(nowMs), level: a.level, state: h.state, why: h.why, delivered: a.delivered }].slice(-100);
      }
    } else if (!ALERT_BAD.includes(h.state)) {
      if (a.sentAt) {
        const msg = 'RECOVERED: fingerprint machine ' + (dev.label || mask(sn)) + ' [' + (dev.tenant || '-') + ' / ' + (dev.branch || '-') + '] is ' + h.state + ' again.';
        const delivered = await notify(env, fetchImpl, msg);
        hr.alerts = [...(hr.alerts || []), { at: iso(nowMs), level: 0, state: h.state, why: 'recovered', delivered }].slice(-100);
      }
      a.badChecks = 0; delete a.sentAt; delete a.level; delete a.state;
    }
    hr.alert = a;
    // 4. report to the branch database (console indicator); never personal data or network details
    if (dev.forward && h.state !== 'disabled') {
      const r = await rpc(store, dev, 'biometric_report_health', { p_state: h.state === 'disabled' ? 'unknown' : h.state,
        p_detail: { why: h.why, pending: pend.count, heartbeat_s: st.lastSeen ? Math.round((nowMs - Date.parse(st.lastSeen)) / 1000) : null,
                    uptime_pct: hr.uptimeOpHoursPct, checked_at: iso(nowMs) } }, fetchImpl, env);
      hr.reportedOk = r.ok;
    }
    await store.setJSON('health/' + sn, hr);
  }
  await store.setJSON('monitor/last-run', summary);
  return summary;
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
  const ks = (await keys(store, 'events/' + d.sn + '/', 300));
  const ev = (await Promise.all(ks.map(k => getJSON(store, k)))).filter(Boolean).sort((a, b) => (b.utc || '').localeCompare(a.utc || '')).slice(0, max);
  return ev.map(e => '    ' + e.time + '   ID ' + e.pin + ' ' + ((d.allowedPins || {})[e.pin] || '') + '   ' +
    (STATUS[e.status] || 'status ' + e.status) + ', ' + (VERIFY[e.verify] || 'verify ' + e.verify) + (e.fwd ? '   -> ' + e.fwd : ''));
}

export async function handleStatus(req, ctx, store, env = {}, nowMs = Date.now()) {
  const url = new URL(req.url);
  const detail = tokenOk(req, url, env);
  const out = [];
  const mon = await getJSON(store, 'monitor/last-run');
  const monAge = mon ? Math.round((nowMs - Date.parse(mon.at)) / 60000) : null;
  for (const d of await listDevices(store)) {
    if (d.enabled && d.forward) await deviceSecret(store, d.sn);      // so its hash is in the log before the first punch
    const st = (await getJSON(store, 'state/' + d.sn)) || {};
    const hr = (await getJSON(store, 'health/' + d.sn)) || {};
    const ago = st.lastSeen ? Math.round((nowMs - Date.parse(st.lastSeen)) / 1000) : null;
    const state = !d.enabled ? 'DISABLED' : ago === null ? 'NOT CONNECTED YET'
      : ago <= HEARTBEAT_SECS * 3 ? 'CONNECTED' : 'LAST SEEN ' + Math.round(ago / 60) + ' min ago';
    const live = computeHealth(d, st, { count: hr.pending || 0, oldestAgeS: 0 }, nowMs);
    const c = st.counts || {};
    out.push([
      state + '   ' + (d.label || '') + '  [' + (d.tenant || '-') + ' / ' + (d.branch || '-') + ']',
      '  Health:        ' + live.state.toUpperCase() + ' (' + live.why + ')' + (hr.uptimeOpHoursPct != null ? '   uptime in branch hours: ' + hr.uptimeOpHoursPct + '%' : ''),
      '  Device:        ' + (detail ? d.sn : mask(d.sn)) + '  mode=' + d.mode,
      '  Last contact:  ' + (st.lastSeen ? st.lastSeen + ' (' + ago + ' s ago, ' + (st.lastRoute || '-') + ')' : '-'),
      '  Handshake:     ' + (st.handshakeAt || 'not yet'),
      '  HTTPS:         ' + (st.https === undefined ? '-' : st.https ? 'yes' : 'NO'),
      '  Firmware:      ' + ((st.info && st.info.firmware) || 'not reported yet') + '   push version: ' + ((st.caps && st.caps.pushver) || '-'),
      '  Heartbeats:    ' + (c.heartbeat || 0) + '   handshakes: ' + (c.handshake || 0) + '   reconnects: ' + (c.reconnects || 0) + '   network changes: ' + (c.ip_changes || 0),
      '  Punches:       new ' + (c.events_new || 0) + ', duplicate ' + (c.events_duplicate || 0) + ', older than 72 h ' + (c.events_too_old || 0) +
        ', clock ahead ' + (c.events_future || 0) + ', malformed ' + (c.events_malformed || 0) + ', not a test user ' + (c.events_pin_not_allowed || 0),
      '  Last punch:    ' + (st.lastEventAt || '-') + '   last delivered: ' + (st.lastForwardOkAt || '-') + '   waiting: ' + (hr.pending || 0),
      '  Forwarding:    ' + (d.forward ? 'on (' + (Object.entries(c).filter(([k]) => k.startsWith('fwd_')).map(([k, v]) => k.slice(4) + '=' + v).join(', ') || 'nothing sent yet') + ')' : 'off'),
      '  Refused:       ' + (Object.entries(st.refused || {}).map(([k, v]) => k + '=' + v).join(', ') || 'none') + (st.lastRefused ? '   last: ' + st.lastRefused.why + ' ' + st.lastRefused.at : ''),
      ...(detail ? [
                    '  Test users:    ' + (Object.entries(d.allowedPins || {}).map(([p, l]) => p + ' ' + l).join(', ') || 'none'),
                    '  Stored punches (newest first, device time):',
                    ...(await recentEvents(store, d).then(ev => ev.length ? ev : ['    none yet'])),
                    '  Pinned IP:     ' + (d.allowedIps.join(', ') || st.learnedIp || '-') + ' (' + d.ipPolicy + ')' + (st.lastRefusedIp ? '   last refused from: ' + st.lastRefusedIp : ''),
                    '  Capabilities:  ' + JSON.stringify(st.caps || {}),
                    '  Device info:   ' + JSON.stringify(st.deviceInfo || {}),
                    '  Dropped:       ' + (Object.entries(c).filter(([k]) => k.startsWith('dropped_')).map(([k, v]) => k.slice(8) + '=' + v).join(', ') || 'none')] : [])
    ].join('\n'));
  }
  const monLine = mon === null ? 'Monitoring:  NOT RUN YET' : monAge > 3 * MONITOR_EVERY_MIN ? 'Monitoring:  UNAVAILABLE (last run ' + monAge + ' min ago)'
    : 'Monitoring:  OK (last run ' + monAge + ' min ago)';
  return text('Cognitive Systems biometric receiver\nChecked ' + iso(nowMs) + '\n' + monLine + '\n\n' + (out.join('\n\n') || 'No devices registered.') + '\n' +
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
  const body = async () => { try { return await req.json(); } catch { return null; } };

  if (req.method === 'POST' && action === 'reset-ip') {
    const st = (await getJSON(store, 'state/' + sn)) || {}; delete st.learnedIp;
    await store.setJSON('state/' + sn, st); await audit(store, sn, nowMs, 'reset_ip'); return json({ ok: true });
  }
  if (req.method === 'POST' && action === 'approve-ip') {          // remote recovery after an ISP address change
    const b = await body(), st = (await getJSON(store, 'state/' + sn)) || {}, dev = await getDevice(store, sn);
    if (!dev || !b || typeof b.ip !== 'string' || b.ip !== st.lastRefusedIp || ip4(b.ip) === null) return json({ error: 'ip must be the last refused IPv4 address' }, 400);
    const rec = { ...dev, allowedIps: [...new Set([...(dev.allowedIps || []), b.ip])].slice(-10), updatedAt: iso(nowMs) };
    if (b.replace === true) rec.allowedIps = [b.ip];
    await store.setJSON('devices/' + sn, rec); await audit(store, sn, nowMs, 'approve_ip', { replace: b.replace === true });
    return json({ ok: true, allowedIps: rec.allowedIps.length });
  }
  if (req.method === 'GET' && action === 'health') {
    const st = (await getJSON(store, 'state/' + sn)) || {}, hr = (await getJSON(store, 'health/' + sn)) || {};
    const au = (await Promise.all((await keys(store, 'audit/' + sn + '/', 500)).slice(-50).map(k => getJSON(store, k)))).filter(Boolean);
    return json({ state: hr.state, why: hr.why, since: hr.since, uptimeOpHoursPct: hr.uptimeOpHoursPct, pending: hr.pending,
      alerts: (hr.alerts || []).slice(-20), transitions: (hr.transitions || []).slice(-50), gaps: st.gaps || [], ipHistory: st.ipHistory || [],
      fwHistory: st.fwHistory || [], lastRefused: st.lastRefused || null, lastRefusedIp: st.lastRefusedIp || null,
      deviceInfo: st.deviceInfo || null, counts: st.counts || {}, audit: au });
  }
  if (action === 'commands') {
    if (req.method === 'GET') return json((await Promise.all((await keys(store, 'cmd/' + sn + '/', 200)).map(k => getJSON(store, k)))).filter(Boolean));
    if (req.method !== 'POST') return json({ error: 'not supported' }, 405);
    const b = await body(), dev = await getDevice(store, sn);
    if (!dev || !dev.enabled || !b || !COMMANDS.includes(b.command)) return json({ error: 'command must be one of ' + COMMANDS.join(', ') }, 400);
    if (!(dev.allowCommands || []).includes(b.command)) return json({ error: 'command not enabled for this machine (verify it on the demo machine, then add it to allowCommands)' }, 403);
    if (b.command === 'REBOOT' && (!dev.opHours || inHours(dev, nowMs))) return json({ error: 'restart refused: inside branch hours or hours not configured' }, 409);
    const T = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
    if (b.command === 'ATTLOG_RESYNC' && (!T.test(b.from || '') || !T.test(b.to || '') || b.from >= b.to ||
        Date.parse(b.to.replace(' ', 'T') + 'Z') - Date.parse(b.from.replace(' ', 'T') + 'Z') > 7 * 86400000)) return json({ error: 'from / to: YYYY-MM-DD HH:MM:SS, at most 7 days' }, 400);
    const ttl = Math.min(Math.max(+b.ttlMin || 10, 1), 60);
    const c = { id: randomInt(1, 2 ** 31 - 1), command: b.command, from: b.from, to: b.to, status: 'queued', createdAt: iso(nowMs), expiresAt: iso(nowMs + ttl * 60000) };
    await store.setJSON('cmd/' + sn + '/' + c.id, c); await audit(store, sn, nowMs, 'command_queued', { id: c.id, command: c.command, ttlMin: ttl });
    return json(c, 201);
  }
  if (req.method === 'PUT' && !action) {
    const b = await body(); if (!b) return json({ error: 'bad json' }, 400);
    const cur = (await getJSON(store, 'devices/' + sn)) || SEED_DEVICES.find(d => d.sn === sn) || {};
    const rec = { ...DEVICE_DEFAULTS, ...cur, sn };
    for (const k of EDITABLE) if (b[k] !== undefined) rec[k] = b[k];
    if (typeof rec.enabled !== 'boolean' || !['test', 'live'].includes(rec.mode) || !['learn', 'pin', 'off'].includes(rec.ipPolicy) ||
        !Array.isArray(rec.allowedIps) || rec.allowedIps.some(x => typeof x !== 'string' || x.length > 45) ||
        !rec.allowedPins || typeof rec.allowedPins !== 'object' || Array.isArray(rec.allowedPins) ||
        Object.entries(rec.allowedPins).some(([p, l]) => !/^[A-Za-z0-9]{1,24}$/.test(p) || typeof l !== 'string' || l.length > 40) ||
        !Array.isArray(rec.allowCommands) || rec.allowCommands.some(c => !COMMANDS.includes(c)) ||
        !validForward(rec.forward) || !validHours(rec.opHours)) return json({ error: 'invalid field' }, 400);
    rec.updatedAt = iso(nowMs);
    await store.setJSON('devices/' + sn, rec); await audit(store, sn, nowMs, 'device_saved', { fields: Object.keys(b).filter(k => EDITABLE.includes(k)) });
    return json(rec);
  }
  return json({ error: 'not supported' }, 405);
}
