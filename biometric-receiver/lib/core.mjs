/* Cognitive Systems biometric receiver: ZKTeco ADMS ("iClock" push protocol) core.
 * Platform-neutral: every handler takes (Request, { ip }, store, env, nowMs) and returns a Response, so the
 * Netlify functions are thin wrappers and the tests run with an in-memory store.
 *
 * Store keys (Netlify Blobs site store, strong consistency). All private; nothing here is served publicly except
 * the connectivity summary on /status.
 *   devices/<SN>             device registry record (admin API; devices.seed.mjs holds synthetic examples only)
 *   state/<SN>               last contact, firmware, network history, counters, per-day reliability records
 *   secrets/<SN>             per-device secret used to sign forwards (never displayed)
 *   events/<SN>/<hash>       one attendance punch (device user ID, time, status, verify mode); hash = dedupe key
 *   pending/<SN>/<hash>      marker: punch stored but not yet accepted by the database (retried by the monitor)
 *   health/<SN>              monitor result: state, history, per-day slots, alert state, summaries sent
 *   cmd/<SN>/<id>            remote command (queued -> sent -> done / failed / expired), with observed effect
 *   ipconf/<sha256(token)>   one-time branch network confirmation (token itself never stored)
 *   audit/<SN|_system>/<ts>  admin actions, network changes, command results
 *   monitor/last-run, monitor/days, monitor/watchdog   monitor self-health
 *   config/telegram          linked Telegram chat (the bot token stays in the environment)
 *
 * Durability: a punch is acknowledged to the machine only after it is stored. Delivery to the database is attempted
 * at once and retried by the monitor until the database has accepted it (idempotent by event key).
 * Never stored: fingerprint templates, face / photo data, user names, operation-log content. */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { SEED_DEVICES } from '../devices.seed.mjs';

export const MAX_BODY = 256 * 1024;
export const RATE_PER_MIN = 120;
export const HEARTBEAT_SECS = 60;        // requested interval; measured on the K40 Pro: 60-70 s
export const ONLINE_MAX_S = 150;         // a gap longer than this is a disconnection
export const OFFLINE_AFTER_S = 300;
export const MAX_EVENTS_PER_UPLOAD = 500;
export const MONITOR_EVERY_MIN = 5;
export const SLOT_DAYS = 8;
const DAYS_KEPT = 14;
const CRITICAL = ['rejected', 'forwarding_failed'];        // alerted 24 h a day
const NON_CRITICAL = ['offline', 'delayed'];               // alerted inside branch hours only (always recorded)
const PENDING_ALERT_S = 1800;
const COMMANDS = ['INFO', 'CHECK', 'REBOOT', 'ATTLOG_RESYNC'];   // never: firmware, reset, delete, user / template transfer

export const DEVICE_DEFAULTS = {
  enabled: false,
  mode: 'test',              // test = only allowedPins are stored; live = every staff ID is stored and forwarded
  tenant: null, branch: null, label: '',
  requireHttps: true,
  ipPolicy: 'pin',           // only allowedIps; a new address is approved through a branch confirmation (never learned)
  allowedIps: [],            // exact IPs or IPv4 CIDR blocks
  allowedPins: {},
  tzOffsetMin: 330,
  maxFutureMin: 10,
  opHours: null,             // { open: 660, close: 1470 } local minutes, close may pass midnight (<= open + 1440)
  allowCommands: [],         // remote commands this machine may receive (each verified on the demo machine first)
  forward: null              // { url: 'https://<ref>.supabase.co', anonKeyEnv: '<NAME>_ANON_KEY' }
};
const EDITABLE = Object.keys(DEVICE_DEFAULTS);

const HDR = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
const text = (body, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...HDR } });
const json = (body, status = 200) => new Response(JSON.stringify(body, null, 2), { status, headers: { 'Content-Type': 'application/json', ...HDR } });
const html = (body, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'", 'Referrer-Policy': 'no-referrer', ...HDR } });
export const notFound = () => text('Not found', 404);

const validSn = sn => /^[A-Z0-9]{6,32}$/i.test(sn || '');
async function getJSON(store, key) { try { return (await store.get(key, { type: 'json' })) || null; } catch { return null; } }
async function del(store, key) { try { await store.delete(key); } catch { /* best effort */ } }
async function keys(store, prefix, max = 1000) { try { return (await store.list({ prefix })).blobs.map(b => b.key).slice(0, max); } catch { return []; } }
const iso = ms => new Date(ms).toISOString();
const sha = s => createHash('sha256').update(s).digest('hex');
const mask = sn => '…' + String(sn).slice(-6);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const dur = s => { s = Math.max(0, Math.round(s)); return s < 60 ? s + 's' : s < 3600 ? Math.floor(s / 60) + 'm ' + (s % 60) + 's' : Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm'; };
const credits = (requests, ms) => Math.round((requests * 2 / 10000 + ms / 3600000 * 10) * 100) / 100;   // Netlify: 2 / 10k requests, 10 / GB-hour (1 GB functions)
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
export const localDate = (ms, tz) => new Date(ms + tz * 60000).toISOString().slice(0, 10);
const dayStartMs = (d, tz) => Date.parse(d + 'T00:00:00Z') - tz * 60000;
export const inHours = (dev, ms) => {
  const h = dev.opHours; if (!h || !Number.isFinite(h.open) || !Number.isFinite(h.close)) return false;
  const m = localMin(ms, dev.tzOffsetMin); return (m >= h.open && m < h.close) || m + 1440 < h.close;
};
/* calls fn(localDate, insideHours, seconds) for each minute between two instants (at most 8 days) */
function spread(dev, fromMs, toMs, fn) {
  for (let t = fromMs, n = 0; t < toMs && n < SLOT_DAYS * 1440; t += 60000, n++) fn(localDate(t, dev.tzOffsetMin), inHours(dev, t), Math.min(60, (toMs - t) / 1000));
}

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

/* ATTLOG line: PIN \t YYYY-MM-DD HH:MM:SS \t status \t verify ... Every well-formed line is kept. */
export function parseAttlog(body, dev, nowMs) {
  const out = { events: [], old: 0, future: 0, bad: 0, over: 0, shape: null };
  const lines = String(body || '').split(/\r?\n/).filter(l => l.trim());
  lines.forEach((line, i) => {
    if (i >= MAX_EVENTS_PER_UPLOAD) { out.over++; return; }
    const f = line.split('\t').map(s => s.trim());
    const pin = f[0], time = f[1] || '';
    if (!/^[A-Za-z0-9]{1,24}$/.test(pin || '') || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time)) {
      out.bad++;
      // diagnosis without data: field names kept, every value and digit masked
      if (!out.shape) out.shape = line.slice(0, 160).replace(/=[^\t ]*/g, '=…').replace(/\d/g, '9');
      return;
    }
    const utc = Date.parse(time.replace(' ', 'T') + 'Z') - dev.tzOffsetMin * 60000;
    if (!Number.isFinite(utc)) { out.bad++; return; }
    if (nowMs - utc > 72 * 3600000) out.old++;
    if (utc - nowMs > dev.maxFutureMin * 60000) out.future++;
    out.events.push({ pin, time, status: (f[2] || '').slice(0, 4), verify: (f[3] || '').slice(0, 4), utc: iso(utc) });
  });
  return out;
}
export const eventKey = (sn, e) => sha([sn, e.pin, e.time, e.status, e.verify].join('|')).slice(0, 40);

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
const validHours = h => h === null || (h && Number.isInteger(h.open) && Number.isInteger(h.close) && h.open >= 0 && h.open < 1440 && h.close > h.open && h.close <= h.open + 1440);

/* per-day reliability record (device-to-receiver measured from real requests; never filled in by the monitor) */
function dayRec(st, d) {
  st.days = st.days || {};
  if (!st.days[d]) {
    st.days[d] = { req: 0, ms: 0, hb: 0, hbIntSum: 0, hbIntN: 0, hbIntMax: 0, outages: 0, unexplained: 0, downS: 0, downOpS: 0,
                   longestS: 0, recoveries: [], ipChanges: 0, rejected: {}, fwdOk: 0, fwdFail: 0, fwdLatMaxS: 0 };
    for (const k of Object.keys(st.days).sort().slice(0, -DAYS_KEPT)) delete st.days[k];
  }
  return st.days[d];
}
const bumpOn = (st, k, n = 1) => { st.counts = st.counts || {}; st.counts[k] = (st.counts[k] || 0) + n; };

async function deliver(store, dev, key, rec, fetchImpl, env, nowMs, st) {
  const hash = key.split('/').pop();
  const r = await rpc(store, dev, 'biometric_checkin', { p_event_key: hash, p_pin: rec.pin, p_punched_at: rec.utc }, fetchImpl, env);
  rec.attempts = (rec.attempts || 0) + 1; rec.lastAttemptAt = iso(nowMs);
  const d = st ? dayRec(st, localDate(nowMs, dev.tzOffsetMin)) : null;
  if (r.ok) {
    rec.fwd = r.out; rec.fwdAt = iso(nowMs); delete rec.lastError;
    await store.setJSON(key, rec); await del(store, 'pending/' + dev.sn + '/' + hash);
    if (st) {
      st.lastForwardOkAt = iso(nowMs); bumpOn(st, 'fwd_' + r.out.replace(/[^a-z_]/g, ''));
      d.fwdOk++; d.fwdLatMaxS = Math.max(d.fwdLatMaxS, Math.round((nowMs - Date.parse(rec.receivedAt)) / 1000));
    }
    return true;
  }
  rec.lastError = r.why; await store.setJSON(key, rec);
  if (st) { st.lastForwardFailAt = iso(nowMs); st.lastForwardError = r.why; bumpOn(st, 'fwd_failed'); d.fwdFail++; }
  return false;
}

/* ------------------------------------------------------------------ notifications (Telegram and / or webhook) */
const TG_TOKEN = /^\d{5,15}:[A-Za-z0-9_-]{30,60}$/;
async function telegram(env, fetchImpl, method, body) {
  if (!TG_TOKEN.test(env.TELEGRAM_BOT_TOKEN || '')) return null;
  try {
    const r = await fetchImpl('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(6000) });
    const out = await r.json().catch(() => null);
    return out && out.ok ? out.result : null;
  } catch { return null; }   // never log the error: the request URL contains the bot token
}
export async function notify(store, env, fetchImpl, msg) {
  console.log('[alert] ' + msg.slice(0, 300));
  let delivered = false;
  const cfg = await getJSON(store, 'config/telegram');
  const chat = env.TELEGRAM_CHAT_ID || (cfg && cfg.chatId);
  if (chat && await telegram(env, fetchImpl, 'sendMessage', { chat_id: chat, text: msg.slice(0, 3900), disable_web_page_preview: true })) delivered = true;
  if (/^https:\/\//.test(env.ALERT_WEBHOOK_URL || '')) {
    try { const r = await fetchImpl(env.ALERT_WEBHOOK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: msg }), signal: AbortSignal.timeout(6000) }); delivered = r.ok || delivered; }
    catch { /* */ }
  }
  return delivered;
}
const who = dev => (dev.label || 'machine ' + mask(dev.sn)) + ' [' + (dev.tenant || '-') + ' / ' + (dev.branch || '-') + ']';

/* ------------------------------------------------------------------ /iclock/* */
export async function handleIclock(req, ctx, store, env = {}, nowMs = Date.now()) {
  const t0 = Date.now();
  const url = new URL(req.url);
  const sn = (url.searchParams.get('SN') || '').trim();
  const route = url.pathname.replace(/\/+$/, '').split('/').pop().toLowerCase();
  const ip = clientIp(req, ctx);
  const dev = await getDevice(store, sn);
  if (!dev || !dev.enabled) { console.log('[iclock] unknown or disabled device refused'); return notFound(); }

  const st = (await getJSON(store, 'state/' + sn)) || {};
  if (!st.recordingSince) st.recordingSince = iso(nowMs);
  const day = dayRec(st, localDate(nowMs, dev.tzOffsetMin));
  const bump = (k, n = 1) => bumpOn(st, k, n);
  const save = async () => { day.req++; day.ms += Date.now() - t0; try { await store.setJSON('state/' + sn, st); } catch { /* best effort */ } };
  const refuse = async (why, res = notFound()) => {
    st.refused = st.refused || {}; st.refused[why] = (st.refused[why] || 0) + 1;
    day.rejected[why] = (day.rejected[why] || 0) + 1;
    st.lastRefused = { at: iso(nowMs), why, route };
    if (why === 'ip_not_allowed') {
      if (st.lastRefusedIp !== ip) { st.lastRefusedIp = ip; st.lastRefusedIpAt = iso(nowMs); }   // private: approved only after branch confirmation
    }
    console.log('[iclock] refused ' + why + ' ' + route + ' …' + sn.slice(-6));
    await save(); return res;
  };

  if (dev.requireHttps && !overHttps(req, url)) return refuse('not_https');
  if (!ipAllowed(ip, dev.allowedIps || [])) return refuse('ip_not_allowed');
  const win = Math.floor(nowMs / 60000);
  st.rl = st.rl && st.rl.w === win ? { w: win, n: st.rl.n + 1 } : { w: win, n: 1 };
  if (st.rl.n > RATE_PER_MIN) return refuse('rate_limited', text('Too many requests', 429));
  if (Number(req.headers.get('content-length') || 0) > MAX_BODY) return refuse('too_large', text('Payload too large', 413));

  // connectivity history: a gap longer than ONLINE_MAX_S is a disconnection; downtime = gap minus one heartbeat
  if (st.lastSeen) {
    const last = Date.parse(st.lastSeen), gap = Math.round((nowMs - last) / 1000);
    if (gap > ONLINE_MAX_S) {
      const explained = st.lastRebootSentAt && Math.abs(Date.parse(st.lastRebootSentAt) - last) < 300000;
      st.gaps = [...(st.gaps || []), { at: iso(nowMs), s: gap, explained: !!explained }].slice(-50); bump('reconnects');
      spread(dev, last + HEARTBEAT_SECS * 1000, nowMs, (d, inside, s) => { const r = dayRec(st, d); r.downS += s; if (inside) r.downOpS += s; });
      day.outages++; if (!explained) day.unexplained++;
      day.longestS = Math.max(day.longestS, gap); day.recoveries = [...day.recoveries, gap].slice(-30);
    }
  }
  if (ip && st.lastIp !== ip) {
    st.ipHistory = [...(st.ipHistory || []), { ip, from: iso(nowMs) }].slice(-20);
    if (st.lastIp) { bump('ip_changes'); day.ipChanges++; }
    st.lastIp = ip;
  }
  st.lastSeen = iso(nowMs); st.https = overHttps(req, url); st.lastRoute = route;
  if (st.effect && nowMs - Date.parse(st.effect.sentAt) > 15 * 60000) delete st.effect;
  console.log('[iclock] ' + req.method + ' ' + route + ' table=' + (url.searchParams.get('table') || url.searchParams.get('tablename') || '-') + ' …' + sn.slice(-6));

  if (req.method === 'GET' && (route === 'cdata' || route === 'push')) {
    st.handshakeAt = st.lastSeen; bump('handshake');
    if (st.effect && ['REBOOT', 'CHECK'].includes(st.effect.command)) await noteEffect(store, sn, st, nowMs, { handshakeAfterS: Math.round((nowMs - Date.parse(st.effect.sentAt)) / 1000) });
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
    if (st.lastHeartbeatAt) {
      const int = Math.round((nowMs - Date.parse(st.lastHeartbeatAt)) / 1000);
      day.hbIntSum += int; day.hbIntN++; day.hbIntMax = Math.max(day.hbIntMax, int);
    }
    st.lastHeartbeatAt = iso(nowMs); bump('heartbeat'); day.hb++;
    await watchdog(store, env, st, nowMs);
    const line = await nextCommand(store, dev, st, nowMs);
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
    const table = (url.searchParams.get('table') || url.searchParams.get('tablename') || route).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 20);
    if (table === 'ATTLOG' || table === 'TRANSACTION') {
      const r = parseAttlog(body, dev, nowMs);
      if (r.shape) console.log('[iclock] unparsed attendance line shape (' + route + '): ' + r.shape);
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
        console.log('[iclock] store failed ' + (err && err.name)); bump('store_failed'); await save();
        return text('Storage unavailable, retry', 503);    // not acknowledged: the machine keeps the punches and resends
      }
      bump('events_new', fresh); bump('events_duplicate', dup); bump('events_too_old', r.old);
      bump('events_future', r.future); bump('events_malformed', r.bad + r.over); bump('events_pin_not_allowed', other);
      if (fresh) st.lastEventAt = iso(nowMs);
      if (st.effect && st.effect.command === 'ATTLOG_RESYNC') {
        const e = st.effect.seen || { lines: 0, new: 0, duplicate: 0 };
        st.effect.seen = { lines: e.lines + r.events.length + r.bad, new: e.new + fresh, duplicate: e.duplicate + dup };
        await noteEffect(store, sn, st, nowMs, { upload: st.effect.seen, route }, true);
      }
      await save();
      return text('OK: ' + (fresh + dup + other + r.bad));
    }
    bump('dropped_' + table.toLowerCase()); await save();   // content discarded unread
    return text('OK');
  }
  bump('other'); await save(); return text('OK');
}

/* the monitor cannot report its own death: the machine's heartbeats check it every 10 minutes */
async function watchdog(store, env, st, nowMs) {
  if (env.MONITOR_ENABLED !== '1') return;
  if (st.wdAt && nowMs - Date.parse(st.wdAt) < 600000) return;
  st.wdAt = iso(nowMs);
  const last = await getJSON(store, 'monitor/last-run'), wd = (await getJSON(store, 'monitor/watchdog')) || {};
  const ageMin = last ? Math.round((nowMs - Date.parse(last.at)) / 60000) : null;
  if ((ageMin === null || ageMin > 20) && (!wd.alertedAt || nowMs - Date.parse(wd.alertedAt) > 6 * 3600000)) {
    wd.alertedAt = iso(nowMs);
    wd.delivered = await notify(store, env, env.fetch || globalThis.fetch, 'MONITORING STOPPED: the scheduled health check has not run for ' +
      (ageMin === null ? 'its first time yet' : ageMin + ' min') + '. Machines are still connecting; alerts may be missed until it recovers.');
    await store.setJSON('monitor/watchdog', wd);
  }
}

/* ------------------------------------------------------------------ remote commands */
const cmdLine = c => c.command === 'ATTLOG_RESYNC' ? 'DATA QUERY ATTLOG StartTime=' + c.from + '\tEndTime=' + c.to : c.command;
async function nextCommand(store, dev, st, nowMs) {
  const sn = dev.sn;
  const list = (await Promise.all((await keys(store, 'cmd/' + sn + '/', 200)).map(k => getJSON(store, k)))).filter(Boolean)
    .filter(c => c.status === 'queued').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const c of list) {
    if (Date.parse(c.expiresAt) <= nowMs) { c.status = 'expired'; await store.setJSON('cmd/' + sn + '/' + c.id, c); await audit(store, sn, nowMs, 'command_expired', { id: c.id, command: c.command }); continue; }
    if (c.notBefore && nowMs < Date.parse(c.notBefore)) continue;
    if (c.command === 'REBOOT' && (!dev.opHours || inHours(dev, nowMs))) continue;          // never during branch hours
    if (!(dev.allowCommands || []).includes(c.command)) continue;
    c.status = 'sent'; c.sentAt = iso(nowMs); await store.setJSON('cmd/' + sn + '/' + c.id, c);
    st.effect = { id: c.id, command: c.command, sentAt: c.sentAt };
    if (c.command === 'REBOOT') st.lastRebootSentAt = c.sentAt;
    await audit(store, sn, nowMs, 'command_sent', { id: c.id, command: c.command });
    return 'C:' + c.id + ':' + cmdLine(c);
  }
  return null;
}
async function noteEffect(store, sn, st, nowMs, effect, keep = false) {
  const c = await getJSON(store, 'cmd/' + sn + '/' + st.effect.id);
  if (c) {
    c.effect = { ...(c.effect || {}), ...effect, at: iso(nowMs) };
    c.verified = c.status === 'done' || c.command === 'REBOOT';   // a restart answers before it restarts, or not at all
    await store.setJSON('cmd/' + sn + '/' + c.id, c);
    await audit(store, sn, nowMs, 'command_effect', { id: c.id, command: c.command, effect: c.effect });
  }
  if (!keep) delete st.effect;
}
const INFO_KEYS = /^(~?DeviceName|FWVersion|FirmVer|PushVersion|UserCount|FPCount|TransactionCount|FaceCount|MaxAttLogCount|MaxUserCount|MaxFingerCount|~ZKFPVersion|IPAddress|MAC|NetMask|GATEIPAddress|DNS|Platform|~SerialNumber|~Platform|~OEMVendor)$/i;
async function ackCommands(store, sn, body, nowMs, st) {
  let cur = null;
  for (const raw of String(body).split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^ID=(\d{1,10})&Return=(-?\d{1,6})&CMD=([A-Z ]{1,20})/i.exec(line);
    if (m) {
      cur = await getJSON(store, 'cmd/' + sn + '/' + m[1]);
      if (!cur || cur.status !== 'sent') { cur = null; bumpOn(st, 'command_replies_ignored'); continue; }   // unknown, replayed or late
      cur.status = +m[2] === 0 ? 'done' : 'failed'; cur.returnCode = +m[2]; cur.ackAt = iso(nowMs);
      if (cur.command === 'INFO') cur.verified = false;
      await store.setJSON('cmd/' + sn + '/' + cur.id, cur);
      await audit(store, sn, nowMs, 'command_' + cur.status, { id: cur.id, command: cur.command, returnCode: cur.returnCode });
      continue;
    }
    // INFO answers come as key=value lines (also '&'-separated on some firmware); only whitelisted keys are kept
    if (cur && cur.command === 'INFO') for (const part of line.split('&')) {
      const kv = /^([~A-Za-z]+)=(.{0,80})$/.exec(part.trim());
      if (kv && INFO_KEYS.test(kv[1])) {
        st.deviceInfo = { ...(st.deviceInfo || {}), [kv[1].replace('~', '')]: kv[2], at: iso(nowMs) };
        if (!cur.verified) { cur.verified = cur.status === 'done'; cur.effect = { infoReceived: true, at: iso(nowMs) }; await store.setJSON('cmd/' + sn + '/' + cur.id, cur); }
      }
    }
  }
}

/* ------------------------------------------------------------------ health + monitor */
export function computeHealth(dev, st, pending, nowMs) {
  if (!dev.enabled) return { state: 'disabled', why: 'device disabled' };
  if (!st.lastSeen) return { state: 'offline', why: 'never connected' };
  const ago = Math.round((nowMs - Date.parse(st.lastSeen)) / 1000);
  if (st.lastRefused && Date.parse(st.lastRefused.at) > Date.parse(st.lastSeen))
    return { state: 'rejected', why: st.lastRefused.why === 'ip_not_allowed' ? 'public IP changed: the machine connects from an address that is not approved'
      : 'connected but rejected: ' + st.lastRefused.why };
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
const SLOTS = SLOT_DAYS * 24 * 60 / MONITOR_EVERY_MIN;
const slotOf = ms => Math.floor(ms / (MONITOR_EVERY_MIN * 60000));
const DEVICE_UP = ['online', 'unstable', 'delayed', 'forwarding_failed'];   // machine reaches the receiver

/* every 5 minutes: retries pending punches, classifies every device, records per-day reliability, raises
   deduplicated alerts with escalation and recovery notices, sends the daily summary, reports to the database */
export async function runMonitor(store, env = {}, nowMs = Date.now()) {
  const t0 = Date.now();
  const fetchImpl = env.fetch || globalThis.fetch;
  const summary = { at: iso(nowMs), devices: 0, retried: 0, delivered: 0, alerts: 0 };
  const wd = await getJSON(store, 'monitor/watchdog');
  if (wd && wd.alertedAt) { await notify(store, env, fetchImpl, 'MONITORING RESTORED: the scheduled health check is running again.'); await del(store, 'monitor/watchdog'); }
  for (const dev of (await listDevices(store)).filter(d => d.enabled)) {
    summary.devices++;
    const sn = dev.sn, st = (await getJSON(store, 'state/' + sn)) || {};
    let pend = await pendingInfo(store, sn, nowMs);
    if (dev.forward) for (const k of pend.keys.slice(0, 50)) {
      const ek = 'events/' + sn + '/' + k.split('/').pop(), rec = await getJSON(store, ek);
      if (!rec || rec.fwd !== 'pending') { await del(store, k); continue; }
      const wait = Math.min(60, 2 ** Math.max(0, (rec.attempts || 0) - 1)) * 60000;
      if (rec.lastAttemptAt && nowMs - Date.parse(rec.lastAttemptAt) < wait) continue;
      summary.retried++; if (await deliver(store, dev, ek, rec, fetchImpl, env, nowMs, st)) summary.delivered++;
    }
    if (summary.retried) { try { await store.setJSON('state/' + sn, st); } catch { /* */ } pend = await pendingInfo(store, sn, nowMs); }
    const h = computeHealth(dev, st, pend, nowMs);
    const hr = (await getJSON(store, 'health/' + sn)) || { slots: {}, alert: null };
    if (hr.state !== h.state) { hr.since = iso(nowMs); hr.transitions = [...(hr.transitions || []), { at: iso(nowMs), from: hr.state || null, to: h.state, why: h.why }].slice(-200); }
    hr.state = h.state; hr.why = h.why; hr.checkedAt = iso(nowMs); hr.pending = pend.count;
    const s = slotOf(nowMs), inside = inHours(dev, nowMs), up = DEVICE_UP.includes(h.state);
    hr.slots[s] = up ? 1 : 0; hr.slots[s + ':h'] = inside ? 1 : 0;
    for (const k of Object.keys(hr.slots)) if (parseInt(k, 10) < s - SLOTS) delete hr.slots[k];
    const ins = Object.keys(hr.slots).filter(k => !k.includes(':') && hr.slots[k + ':h']);
    hr.uptimeOpHoursPct = ins.length ? Math.round(1000 * ins.filter(k => hr.slots[k]).length / ins.length) / 10 : null;
    // per-day monitor view (a slot without a run stays unknown; it is never counted as up)
    const d = localDate(nowMs, dev.tzOffsetMin);
    hr.days = hr.days || {};
    const md = hr.days[d] = hr.days[d] || { runs: 0, up: 0, opRuns: 0, opUp: 0, probeOk: 0, probeFail: 0, pendingMax: 0 };
    md.runs++; if (up) md.up++; if (inside) { md.opRuns++; if (up) md.opUp++; } md.pendingMax = Math.max(md.pendingMax, pend.count);
    for (const k of Object.keys(hr.days).sort().slice(0, -DAYS_KEPT)) delete hr.days[k];

    // alerts: critical 24 h a day, non-critical inside branch hours only; 2 consecutive bad checks; reminder 1 h, then 6 h
    const alertState = h.state === 'delayed' && pend.oldestAgeS < PENDING_ALERT_S ? null : h.state;
    const isBad = CRITICAL.includes(alertState) || NON_CRITICAL.includes(alertState);
    const may = CRITICAL.includes(alertState) || !dev.opHours || inside;
    const a = hr.alert || { badChecks: 0 };
    if (isBad && may) {
      a.badChecks++;
      const since = a.sentAt ? nowMs - Date.parse(a.sentAt) : null;
      const due = a.badChecks >= 2 && (!a.sentAt || a.state !== alertState || (a.level === 1 && since >= 3600000) || (a.level >= 2 && since >= 6 * 3600000));
      if (due) {
        a.level = a.state === alertState ? (a.level || 0) + 1 : 1; a.sentAt = iso(nowMs); a.state = alertState; summary.alerts++;
        if (a.level === 1 && !a.firstAt) a.firstAt = iso(nowMs);
        const title = { offline: 'OFFLINE', rejected: st.lastRefused && st.lastRefused.why === 'ip_not_allowed' ? 'PUBLIC IP CHANGED' : 'REQUESTS REJECTED',
                        forwarding_failed: 'DATABASE FORWARDING FAILED', delayed: 'ATTENDANCE PENDING' }[alertState];
        const extra = title === 'PUBLIC IP CHANGED' ? ' Ask the branch contact to confirm the network (link from the admin), then it is approved remotely.' : '';
        a.delivered = await notify(store, env, fetchImpl, (a.level > 1 ? '[REMINDER ' + a.level + '] ' : '') + title + ': fingerprint ' + who(dev) + ' - ' + h.why + '.' + extra + ' Manual check-in remains available.');
        hr.alerts = [...(hr.alerts || []), { at: iso(nowMs), level: a.level, state: alertState, why: h.why, delivered: a.delivered }].slice(-100);
      }
    } else if (!isBad) {
      if (a.sentAt) {
        const down = Math.round((nowMs - Date.parse(a.firstAt || a.sentAt)) / 1000);
        const delivered = await notify(store, env, fetchImpl, 'RECOVERED: fingerprint ' + who(dev) + ' is ' + h.state + ' again (alert open ' + dur(down) + ').');
        hr.alerts = [...(hr.alerts || []), { at: iso(nowMs), level: 0, state: h.state, why: 'recovered', delivered }].slice(-100);
      }
      a.badChecks = 0; delete a.sentAt; delete a.level; delete a.state; delete a.firstAt;
    }
    hr.alert = a;
    // accepted address change (inside the approved list): informational, once per change
    const ipc = (st.counts && st.counts.ip_changes) || 0;
    if (hr.ipChangesSeen === undefined) hr.ipChangesSeen = ipc;
    if (ipc > hr.ipChangesSeen) {
      hr.ipChangesSeen = ipc;
      await notify(store, env, fetchImpl, 'NETWORK CHANGED: fingerprint ' + who(dev) + ' now connects from a different public address inside its approved range. No action needed unless this repeats.');
    }
    // daily summary of the previous local day, once
    const y = localDate(nowMs - 86400000, dev.tzOffsetMin);
    if (hr.summarySent !== y && st.days && st.days[y] && localMin(nowMs, dev.tzOffsetMin) >= 5) {
      hr.summarySent = y;
      const mon = (await getJSON(store, 'monitor/days')) || {};
      await notify(store, env, fetchImpl, dailySummary(dev, st, hr, mon, y, nowMs).text);
    }
    if (dev.forward) {
      const r = await rpc(store, dev, 'biometric_report_health', { p_state: h.state,
        p_detail: { why: h.why, pending: pend.count, heartbeat_s: st.lastSeen ? Math.round((nowMs - Date.parse(st.lastSeen)) / 1000) : null,
                    uptime_pct: hr.uptimeOpHoursPct, checked_at: iso(nowMs) } }, fetchImpl, env);
      hr.reportedOk = r.ok; if (r.ok) md.probeOk++; else md.probeFail++;
    }
    await store.setJSON('health/' + sn, hr);
  }
  const prev = (await getJSON(store, 'monitor/last-run')) || {};
  summary.ms = Date.now() - t0;
  summary.recent = [...(prev.recent || []), iso(nowMs)].slice(-24);
  await store.setJSON('monitor/last-run', summary);
  const days = (await getJSON(store, 'monitor/days')) || {}, d = localDate(nowMs, 330);
  days[d] = { runs: ((days[d] || {}).runs || 0) + 1, ms: ((days[d] || {}).ms || 0) + summary.ms };
  for (const k of Object.keys(days).sort().slice(0, -DAYS_KEPT)) delete days[k];
  await store.setJSON('monitor/days', days);
  if (/^https:\/\/hc-ping\.com\/[0-9a-f-]{36}$/.test(env.HEALTHCHECK_PING_URL || '')) { try { await fetchImpl(env.HEALTHCHECK_PING_URL, { signal: AbortSignal.timeout(5000) }); } catch { /* */ } }
  return summary;
}

/* daily endurance summary for one local date; heartbeat-based figures come from real requests only */
export function dailySummary(dev, st, hr, mon, date, nowMs) {
  const r = (st.days || {})[date] || dayRec({}, date), md = (hr.days || {})[date] || { runs: 0, up: 0, opRuns: 0, opUp: 0, probeOk: 0, probeFail: 0, pendingMax: 0 };
  const start = Math.max(dayStartMs(date, dev.tzOffsetMin), st.recordingSince ? Date.parse(st.recordingSince) : 0);
  const end = Math.min(dayStartMs(date, dev.tzOffsetMin) + 86400000, nowMs);
  let total = 0, opTotal = 0, openDown = 0, openDownOp = 0;
  spread(dev, start, end, (d, inside, s) => { total += s; if (inside) opTotal += s; });
  // an outage still open at the end of the period counts as down (not yet in the record)
  if (st.lastSeen && end - Date.parse(st.lastSeen) > ONLINE_MAX_S * 1000)
    spread(dev, Math.max(start, Date.parse(st.lastSeen) + HEARTBEAT_SECS * 1000), end, (d, inside, s) => { openDown += s; if (inside) openDownOp += s; });
  const down = r.downS + openDown, downOp = r.downOpS + openDownOp;
  const pct = (a, b) => b > 0 ? (Math.round(1000 * (1 - a / b)) / 10) + '%' : 'n/a';
  const expectedHb = Math.floor(total / HEARTBEAT_SECS), expectedChecks = Math.floor(total / (MONITOR_EVERY_MIN * 60));
  const m = mon[date] || { runs: 0, ms: 0 };
  const data = { date, monitoredS: Math.round(total), opHoursS: Math.round(opTotal), uptimePct: pct(down, total), opUptimePct: pct(downOp, opTotal),
    heartbeats: r.hb, expectedHeartbeats: expectedHb, intervalExpectedS: HEARTBEAT_SECS, intervalAvgS: r.hbIntN ? Math.round(r.hbIntSum / r.hbIntN) : null,
    intervalMaxS: r.hbIntMax, disconnections: r.outages, unexplained: r.unexplained, longestS: r.longestS, recoveriesS: r.recoveries,
    openOutageS: Math.round(openDown), ipChanges: r.ipChanges, rejected: r.rejected, deliveriesOk: r.fwdOk, deliveriesFailed: r.fwdFail,
    deliveryMaxS: r.fwdLatMaxS, probesOk: md.probeOk, probesFailed: md.probeFail, pendingMax: md.pendingMax,
    monitorChecks: md.runs, expectedChecks, monitorUnknownChecks: Math.max(0, expectedChecks - md.runs),
    cost: { requests: r.req, computeS: Math.round(r.ms / 1000), receiverCredits: credits(r.req, r.ms), monitorRuns: m.runs, monitorS: Math.round(m.ms / 1000), monitorCredits: credits(0, m.ms) } };
  const rej = Object.entries(r.rejected).map(([k, v]) => k + ' ' + v).join(', ') || '0';
  const lines = [
    'DAILY RELIABILITY ' + date + ' - fingerprint ' + who(dev),
    'Monitored: ' + dur(total) + (total < 86000 ? ' (partial day)' : '') + '; health checks ' + md.runs + '/' + expectedChecks + (data.monitorUnknownChecks ? ' (' + data.monitorUnknownChecks + ' missing, counted as unknown)' : ''),
    'MACHINE -> RECEIVER: uptime ' + data.uptimePct + ', branch hours ' + data.opUptimePct + ' (down ' + dur(down) + ')',
    '  heartbeats ' + r.hb + ' of ~' + expectedHb + ' expected; interval expected ' + HEARTBEAT_SECS + ' s, observed avg ' + (data.intervalAvgS ?? '-') + ' s, max ' + r.hbIntMax + ' s',
    '  disconnections ' + r.outages + ' (unexplained ' + r.unexplained + '), longest ' + dur(r.longestS) + (r.recoveries.length ? ', recovered after ' + r.recoveries.map(dur).join(' / ') : '') + (openDown ? '; STILL DOWN ' + dur(openDown) : ''),
    '  public IP changes ' + r.ipChanges + '; rejected requests ' + rej,
    'RECEIVER -> DATABASE: deliveries ' + r.fwdOk + ' ok / ' + r.fwdFail + ' failed' + (r.fwdOk ? ' (slowest ' + dur(r.fwdLatMaxS) + ')' : '') + '; health probes ' + md.probeOk + ' ok / ' + md.probeFail + ' failed; pending max ' + md.pendingMax,
    'COST (measured): receiver ' + r.req + ' requests, ' + data.cost.computeS + ' s compute = ' + data.cost.receiverCredits + ' credits; monitor ' + m.runs + ' runs, ' + data.cost.monitorS + ' s = ' + data.cost.monitorCredits + ' credits'
  ];
  return { text: lines.join('\n'), data };
}

/* ------------------------------------------------------------------ branch network confirmation (/confirm-network/<token>) */
const page = (title, body, form = '', status = 200) => html('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) +
  '</title><body style="font:16px system-ui,sans-serif;max-width:30rem;margin:2rem auto;padding:0 1rem;line-height:1.5"><h1 style="font-size:1.3rem">' + esc(title) + '</h1>' + body + form + '</body>', status);
export async function handleConfirm(req, ctx, store, env = {}, nowMs = Date.now()) {
  const url = new URL(req.url);
  const token = url.pathname.replace(/\/+$/, '').split('/').pop();
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) return notFound();
  const key = 'ipconf/' + sha(token), rec = await getJSON(store, key);
  if (!rec || rec.status !== 'open' || Date.parse(rec.expiresAt) <= nowMs) return page('Link expired', '<p>This confirmation link is no longer valid. Please ask for a new one.</p>', '', 410);
  const dev = await getDevice(store, rec.sn);
  if (!dev) return notFound();
  if (req.method === 'GET')
    return page('Confirm the branch network', '<p>This confirms the internet connection of the fingerprint machine at <b>' + esc(dev.label || 'your branch') +
      '</b>.</p><ol><li>Connect this phone to the <b>branch Wi-Fi</b> (the same network as the machine).</li><li>Turn <b>mobile data off</b>.</li><li>Press the button.</li></ol>',
      '<form method="post"><button style="font-size:1.1rem;padding:.7rem 1.4rem">Confirm</button></form>');
  if (req.method !== 'POST') return notFound();
  const ip = clientIp(req, ctx);
  rec.attempts = (rec.attempts || 0) + 1;
  if (ip !== rec.ip) {
    if (rec.attempts >= 5) rec.status = 'locked';
    await store.setJSON(key, rec);
    await audit(store, rec.sn, nowMs, 'ip_confirm_mismatch', { attempt: rec.attempts, observed: ip, expected: rec.ip });
    return page('Not on the branch Wi-Fi', '<p>This phone is not connected through the same internet connection as the machine. Connect to the branch Wi-Fi, turn mobile data off and try again.</p>' +
      (rec.status === 'locked' ? '<p>Too many attempts: please ask for a new link.</p>' : ''), rec.status === 'locked' ? '' : '<form method="post"><button style="font-size:1.1rem;padding:.7rem 1.4rem">Try again</button></form>');
  }
  rec.status = 'confirmed'; rec.confirmedAt = iso(nowMs); await store.setJSON(key, rec);
  const st = (await getJSON(store, 'state/' + rec.sn)) || {};
  st.ipConfirmed = { ip, at: iso(nowMs), via: 'branch_contact' };
  await store.setJSON('state/' + rec.sn, st);
  await audit(store, rec.sn, nowMs, 'ip_confirmed_by_branch', { ip });
  let approved = false;
  if (rec.autoApprove) { await approveIp(store, rec.sn, ip, rec.replace, nowMs, 'branch confirmation (pre-authorised by admin)'); approved = true; }
  await notify(store, env, env.fetch || globalThis.fetch, 'BRANCH CONFIRMED NETWORK: fingerprint ' + who(dev) + '. ' +
    (approved ? 'The new address is approved; the machine reconnects within about a minute.' : 'Approve it from the admin API to let the machine back in.'));
  return page('Thank you', '<p>The branch network is confirmed.' + (approved ? ' The machine will reconnect within a minute or two.' : '') + ' You can close this page.</p>');
}
async function approveIp(store, sn, ip, replace, nowMs, via) {
  const dev = await getDevice(store, sn);
  const before = dev.allowedIps || [];
  const rec = { ...dev, allowedIps: replace ? [ip] : [...new Set([...before, ip])].slice(-10), updatedAt: iso(nowMs) };
  await store.setJSON('devices/' + sn, rec);
  await audit(store, sn, nowMs, 'network_changed', { via, before, after: rec.allowedIps });
  return rec.allowedIps;
}

/* ------------------------------------------------------------------ /status */
function tokenOk(req, env, allowRead = false) {
  const got = String((req.headers.get('authorization') || '').replace(/^Bearer\s+/i, ''));
  const ok = want => { want = String(want || ''); return want.length >= 24 && timingSafeEqual(Buffer.from(sha(got)), Buffer.from(sha(want))); };
  return ok(env.RECEIVER_ADMIN_TOKEN) || (allowRead && ok(env.RECEIVER_READONLY_TOKEN));   // header only, never the query string
}
async function recentEvents(store, d, max = 20) {
  const ks = (await keys(store, 'events/' + d.sn + '/', 300));
  const ev = (await Promise.all(ks.map(k => getJSON(store, k)))).filter(Boolean).sort((a, b) => (b.utc || '').localeCompare(a.utc || '')).slice(0, max);
  return ev.map(e => '    ' + e.time + '   ID ' + e.pin + ' ' + ((d.allowedPins || {})[e.pin] || '') + '   ' +
    (STATUS[e.status] || 'status ' + e.status) + ', ' + (VERIFY[e.verify] || 'verify ' + e.verify) + (e.fwd ? '   -> ' + e.fwd : ''));
}

export async function handleStatus(req, ctx, store, env = {}, nowMs = Date.now()) {
  const detail = tokenOk(req, env);
  const out = [];
  const mon = await getJSON(store, 'monitor/last-run');
  const monAge = mon ? Math.round((nowMs - Date.parse(mon.at)) / 60000) : null;
  for (const d of await listDevices(store)) {
    if (d.enabled && d.forward) await deviceSecret(store, d.sn);
    const st = (await getJSON(store, 'state/' + d.sn)) || {};
    const hr = (await getJSON(store, 'health/' + d.sn)) || {};
    const ago = st.lastSeen ? Math.round((nowMs - Date.parse(st.lastSeen)) / 1000) : null;
    const state = !d.enabled ? 'DISABLED' : ago === null ? 'NOT CONNECTED YET'
      : ago <= HEARTBEAT_SECS * 3 ? 'CONNECTED' : 'LAST SEEN ' + Math.round(ago / 60) + ' min ago';
    const live = computeHealth(d, st, { count: hr.pending || 0, oldestAgeS: 0 }, nowMs);
    const c = st.counts || {};
    out.push([
      state + '   ' + (d.label || '') + '  [' + (d.tenant || '-') + ' / ' + (d.branch || '-') + ']',
      '  Health:        ' + live.state.toUpperCase() + ' (' + (live.state === 'rejected' && !detail ? 'connected but rejected' : live.why) + ')' +
        (hr.uptimeOpHoursPct != null ? '   uptime in branch hours: ' + hr.uptimeOpHoursPct + '%' : ''),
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
                    '  Allowed IPs:   ' + (d.allowedIps.join(', ') || '-') + (st.lastRefusedIp ? '   last refused from: ' + st.lastRefusedIp : ''),
                    '  Capabilities:  ' + JSON.stringify(st.caps || {}),
                    '  Device info:   ' + JSON.stringify(st.deviceInfo || {}),
                    '  Dropped:       ' + (Object.entries(c).filter(([k]) => k.startsWith('dropped_')).map(([k, v]) => k.slice(8) + '=' + v).join(', ') || 'none')] : [])
    ].join('\n'));
  }
  const lastHour = mon && mon.recent ? mon.recent.filter(t => nowMs - Date.parse(t) <= 3600000).length : 0;
  const monLine = mon === null ? 'Monitoring:  NOT RUN YET' : monAge > 3 * MONITOR_EVERY_MIN ? 'Monitoring:  UNAVAILABLE (last run ' + monAge + ' min ago)'
    : 'Monitoring:  OK (last run ' + monAge + ' min ago, ' + lastHour + ' runs in the last hour, ' + (mon.ms ?? '-') + ' ms)';
  return text('Cognitive Systems biometric receiver\nChecked ' + iso(nowMs) + '\n' + monLine + '\n\n' + (out.join('\n\n') || 'No devices registered.') + '\n' +
    (detail ? '' : '\nConnectivity only. Individual attendance records need the admin token (Authorization header).\n'));
}

/* ------------------------------------------------------------------ /admin/*  (off until RECEIVER_ADMIN_TOKEN is set) */
export async function handleAdmin(req, ctx, store, env = {}, nowMs = Date.now()) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '');
  const fetchImpl = env.fetch || globalThis.fetch;
  if (req.method === 'GET' && path === '/admin/fleet' && tokenOk(req, env, true)) return json(await fleet(store, nowMs));
  if (!tokenOk(req, env)) return notFound();
  const body = async () => { try { return await req.json(); } catch { return null; } };

  if (path.startsWith('/admin/telegram/')) {
    const action = path.split('/').pop();
    if (!TG_TOKEN.test(env.TELEGRAM_BOT_TOKEN || '')) return json({ error: 'TELEGRAM_BOT_TOKEN is not set in the receiver environment' }, 409);
    if (req.method === 'POST' && action === 'link-code') {
      const me = await telegram(env, fetchImpl, 'getMe');
      const code = 'link-' + randomInt(100000, 999999);
      await store.setJSON('config/telegram-link', { code, expiresAt: iso(nowMs + 15 * 60000) });
      return json({ bot: me && me.username ? '@' + me.username : null, code, instructions: 'Open the bot in Telegram, press Start, then send exactly: ' + code });
    }
    if (req.method === 'POST' && action === 'link') {
      const l = await getJSON(store, 'config/telegram-link');
      if (!l || Date.parse(l.expiresAt) <= nowMs) return json({ error: 'no valid link code; create one first' }, 409);
      const ups = (await telegram(env, fetchImpl, 'getUpdates', { limit: 100, allowed_updates: ['message'] })) || [];
      const hit = ups.map(u => u.message).filter(Boolean).reverse().find(m => m.chat && m.chat.type === 'private' && String(m.text || '').trim() === l.code);
      if (!hit) return json({ error: 'code not received yet: send it to the bot and try again' }, 404);
      await store.setJSON('config/telegram', { chatId: hit.chat.id, linkedAt: iso(nowMs) });
      await del(store, 'config/telegram-link');
      await audit(store, '_system', nowMs, 'telegram_linked');
      const delivered = await notify(store, env, fetchImpl, 'TEST: Cognitive Systems fingerprint alerts are linked to this chat. You will receive offline, recovery, IP change, rejection, database, pending-attendance and monitoring alerts here, plus a daily reliability summary.');
      return json({ ok: true, delivered });
    }
    if (req.method === 'POST' && action === 'test') {
      const delivered = await notify(store, env, fetchImpl, 'TEST: Cognitive Systems fingerprint alerts are working (' + iso(nowMs) + ').');
      await audit(store, '_system', nowMs, 'telegram_test', { delivered });
      return json({ delivered });
    }
    return json({ error: 'not supported' }, 405);
  }

  const parts = path.split('/').slice(3);       // /admin/devices/SN/action
  if (!path.startsWith('/admin/devices')) return json({ error: 'not supported' }, 405);
  const sn = parts[0] || '', action = parts[1] || '';
  if (req.method === 'GET' && !sn) return json(await listDevices(store));
  if (!validSn(sn)) return json({ error: 'bad serial' }, 400);

  if (req.method === 'POST' && action === 'ip-confirmation') {
    // step 1 of a network change: a one-time link for an authorised branch contact on the branch Wi-Fi
    const b = (await body()) || {}, st = (await getJSON(store, 'state/' + sn)) || {}, dev = await getDevice(store, sn);
    if (!dev || ip4(st.lastRefusedIp) === null) return json({ error: 'no refused address recorded for this machine' }, 409);
    const token = randomBytes(24).toString('base64url'), ttl = Math.min(Math.max(+b.ttlMin || 60, 5), 240);
    await store.setJSON('ipconf/' + sha(token), { sn, ip: st.lastRefusedIp, createdAt: iso(nowMs), expiresAt: iso(nowMs + ttl * 60000),
      autoApprove: b.autoApprove !== false, replace: b.replace === true, status: 'open', attempts: 0 });
    await audit(store, sn, nowMs, 'ip_confirmation_created', { ip: st.lastRefusedIp, ttlMin: ttl, autoApprove: b.autoApprove !== false, replace: b.replace === true });
    return json({ url: url.origin + '/confirm-network/' + token, expiresAt: iso(nowMs + ttl * 60000),
      message: 'Send this link to the branch manager. They open it on a phone connected to the branch Wi-Fi (mobile data off) and press Confirm.' }, 201);
  }
  if (req.method === 'POST' && action === 'approve-ip') {
    // step 2 (if not pre-authorised): only an address the branch has confirmed in the last 24 h
    const b = await body(), st = (await getJSON(store, 'state/' + sn)) || {}, dev = await getDevice(store, sn);
    if (!dev || !b || typeof b.ip !== 'string' || ip4(b.ip) === null) return json({ error: 'ip must be an IPv4 address' }, 400);
    if (!st.ipConfirmed || st.ipConfirmed.ip !== b.ip || nowMs - Date.parse(st.ipConfirmed.at) > 86400000)
      return json({ error: 'branch confirmation required: create an ip-confirmation link first' }, 409);
    const list = await approveIp(store, sn, b.ip, b.replace === true, nowMs, 'admin approval after branch confirmation');
    return json({ ok: true, allowedIps: list.length });
  }
  if (req.method === 'POST' && action === 'note') {      // e.g. "power-cycle test 14:05" — explains a disconnection in the record
    const b = await body(); if (!b || typeof b.text !== 'string' || !b.text.trim() || b.text.length > 200) return json({ error: 'text (1-200 chars)' }, 400);
    await audit(store, sn, nowMs, 'note', { text: b.text.trim() }); return json({ ok: true });
  }
  if (req.method === 'GET' && action === 'daily') {
    const dev = await getDevice(store, sn); if (!dev) return json({ error: 'unknown device' }, 404);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date') || '') ? url.searchParams.get('date') : localDate(nowMs, dev.tzOffsetMin);
    const s = dailySummary(dev, (await getJSON(store, 'state/' + sn)) || {}, (await getJSON(store, 'health/' + sn)) || {}, (await getJSON(store, 'monitor/days')) || {}, date, nowMs);
    return json(s);
  }
  if (req.method === 'GET' && action === 'health') {
    const st = (await getJSON(store, 'state/' + sn)) || {}, hr = (await getJSON(store, 'health/' + sn)) || {};
    const au = (await Promise.all((await keys(store, 'audit/' + sn + '/', 1000)).sort().slice(-80).map(k => getJSON(store, k)))).filter(Boolean);
    return json({ state: hr.state, why: hr.why, since: hr.since, uptimeOpHoursPct: hr.uptimeOpHoursPct, pending: hr.pending,
      alerts: (hr.alerts || []).slice(-20), transitions: (hr.transitions || []).slice(-50), gaps: st.gaps || [], ipHistory: st.ipHistory || [],
      fwHistory: st.fwHistory || [], lastRefused: st.lastRefused || null, lastRefusedIp: st.lastRefusedIp || null, ipConfirmed: st.ipConfirmed || null,
      deviceInfo: st.deviceInfo || null, counts: st.counts || {}, audit: au, monitor: await getJSON(store, 'monitor/last-run') });
  }
  if (action === 'commands') {
    if (req.method === 'GET') return json((await Promise.all((await keys(store, 'cmd/' + sn + '/', 200)).map(k => getJSON(store, k)))).filter(Boolean));
    if (req.method !== 'POST') return json({ error: 'not supported' }, 405);
    const b = await body(), dev = await getDevice(store, sn);
    if (!dev || !dev.enabled || !b || !COMMANDS.includes(b.command)) return json({ error: 'command must be one of ' + COMMANDS.join(', ') }, 400);
    if (!(dev.allowCommands || []).includes(b.command)) return json({ error: 'command not enabled for this machine (verify it on the demo machine, then add it to allowCommands)' }, 403);
    const delay = Math.min(Math.max(+b.notBeforeMin || 0, 0), 1440), notBefore = nowMs + delay * 60000;
    if (b.command === 'REBOOT' && (!dev.opHours || inHours(dev, notBefore))) return json({ error: 'restart refused: inside branch hours or hours not configured' }, 409);
    const T = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
    if (b.command === 'ATTLOG_RESYNC' && (!T.test(b.from || '') || !T.test(b.to || '') || b.from >= b.to ||
        Date.parse(b.to.replace(' ', 'T') + 'Z') - Date.parse(b.from.replace(' ', 'T') + 'Z') > 7 * 86400000)) return json({ error: 'from / to: YYYY-MM-DD HH:MM:SS, at most 7 days' }, 400);
    const ttl = Math.min(Math.max(+b.ttlMin || 10, 1), 60);
    const c = { id: randomInt(1, 2 ** 31 - 1), command: b.command, from: b.from, to: b.to, status: 'queued', createdAt: iso(nowMs),
      notBefore: delay ? iso(notBefore) : undefined, expiresAt: iso(notBefore + ttl * 60000) };
    await store.setJSON('cmd/' + sn + '/' + c.id, c); await audit(store, sn, nowMs, 'command_queued', { id: c.id, command: c.command, ttlMin: ttl, notBefore: c.notBefore });
    return json(c, 201);
  }
  if (req.method === 'PUT' && !action) {
    const b = await body(); if (!b) return json({ error: 'bad json' }, 400);
    const cur = (await getJSON(store, 'devices/' + sn)) || SEED_DEVICES.find(d => d.sn === sn) || {};
    const rec = { ...DEVICE_DEFAULTS, ...cur, sn };
    for (const k of EDITABLE) if (b[k] !== undefined) rec[k] = b[k];
    if (typeof rec.enabled !== 'boolean' || !['test', 'live'].includes(rec.mode) || rec.ipPolicy !== 'pin' ||
        !Array.isArray(rec.allowedIps) || rec.allowedIps.some(x => typeof x !== 'string' || x.length > 45 || (ip4(x.split('/')[0]) === null)) ||
        !rec.allowedPins || typeof rec.allowedPins !== 'object' || Array.isArray(rec.allowedPins) ||
        Object.entries(rec.allowedPins).some(([p, l]) => !/^[A-Za-z0-9]{1,24}$/.test(p) || typeof l !== 'string' || l.length > 40) ||
        !Array.isArray(rec.allowCommands) || rec.allowCommands.some(c => !COMMANDS.includes(c)) ||
        !validForward(rec.forward) || !validHours(rec.opHours)) return json({ error: 'invalid field' }, 400);
    rec.updatedAt = iso(nowMs);
    await store.setJSON('devices/' + sn, rec);
    await audit(store, sn, nowMs, 'device_saved', { fields: Object.keys(b).filter(k => EDITABLE.includes(k)) });
    if (JSON.stringify(cur.allowedIps || []) !== JSON.stringify(rec.allowedIps)) await audit(store, sn, nowMs, 'network_changed', { via: 'admin registry edit', before: cur.allowedIps || [], after: rec.allowedIps });
    return json(rec);
  }
  return json({ error: 'not supported' }, 405);
}

/* fleet overview for the Command Centre: state and reliability only, no network details or attendance */
async function fleet(store, nowMs) {
  const out = [];
  for (const d of await listDevices(store)) {
    const st = (await getJSON(store, 'state/' + d.sn)) || {}, hr = (await getJSON(store, 'health/' + d.sn)) || {};
    out.push({ device: mask(d.sn), label: d.label, tenant: d.tenant, branch: d.branch, enabled: d.enabled, mode: d.mode,
      state: hr.state || null, since: hr.since || null, why: hr.state === 'rejected' ? 'connected but rejected' : hr.why || null,
      lastContactS: st.lastSeen ? Math.round((nowMs - Date.parse(st.lastSeen)) / 1000) : null, uptimeOpHoursPct: hr.uptimeOpHoursPct ?? null,
      pending: hr.pending || 0, lastAlert: (hr.alerts || []).slice(-1)[0] || null, firmware: (st.info && st.info.firmware) || null });
  }
  const mon = await getJSON(store, 'monitor/last-run');
  return { checkedAt: iso(nowMs), monitorLastRun: mon ? mon.at : null, devices: out };
}
