#!/usr/bin/env node
/**
 * verify-today.mjs — zero-dependency functional verification of today's features.
 *
 *   ELECTRON_RUN_AS_NODE=1 "/Applications/Visual Studio Code.app/Contents/MacOS/Code" scripts/verify-today.mjs
 *   (or plain `node scripts/verify-today.mjs` where node is on PATH)
 *
 * - Builds BOTH tenants (thalasso, labella) into a throw-away temp dir using a dummy Supabase URL / anon JWT
 *   (dist/ is not touched, no real credentials are read).
 * - Loads each tenant's real dist/config.js + dist/app.js into a node:vm sandbox with a fake DOM and a mocked
 *   Supabase client. NO network calls are possible.
 * - Reports PASS / FAIL (+ root cause and src/js file:line) for 17 areas. READ-ONLY: never edits app code.
 * Only uses node:vm, node:fs, node:assert, node:os, node:path, node:zlib (to build a test .xlsx).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build, readGuide, minsToText as buildMinsToText } from './build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS_DIR = path.join(ROOT, 'src', 'js');
const TENANTS = ['thalasso', 'labella'];

/* ------------------------------------------------------------------ source index (for file:line reporting) */
const SRC = fs.readdirSync(JS_DIR).filter(f => f.endsWith('.js')).sort()
  .map(f => ({ file: 'src/js/' + f, lines: fs.readFileSync(path.join(JS_DIR, f), 'utf8').split('\n') }));
const defLine = name => {
  const re = new RegExp('^(?:async\\s+)?function\\s+' + name + '\\b|^(?:const|let)\\s+' + name + '\\b');
  for (const s of SRC) { const i = s.lines.findIndex(l => re.test(l)); if (i >= 0) return `${s.file}:${i + 1}`; }
  return '(definition not found)';
};
const lineOf = snippet => {
  for (const s of SRC) { const i = s.lines.findIndex(l => l.includes(snippet)); if (i >= 0) return `${s.file}:${i + 1}`; }
  return '(not found)';
};

/* ------------------------------------------------------------------ reporting */
const results = [];           // {tenant, area, name, ok, detail, note}
let curTenant = '-', curArea = 0;
const AREAS = {
  1: 'DOM ID & handler wiring audit', 2: 'Booking form: single branch selector + fixed today date',
  3: 'Room View flexbox / true-minute positioning / unassigned-left', 4: '2nd therapist name resolution',
  5: 'Excel-style booking table + inline name edit', 6: 'Revenue gate (pending excluded) + partial upgrade balance',
  7: 'Split payments + LaBella 5% GST on non-cash only', 8: 'Roster rollover / hide toggle / editable arrival',
  9: 'Smart auto-assign ranking', 10: 'Branch hours editor + zero room buffer',
  11: 'Ops Command Center: header KPIs, capsule roster, booking ribbon, gradient Room View',
  12: 'Admin tab, membership revenue + branch-locked importer, group booking',
  13: 'Front-desk + Membership drawer, Admin sub-tabs + compact services, room management',
  14: 'Save Hours branch uuid + live branch hours on load',
  15: 'Manager & Front-Desk Guide: docs page, in-app Guide button + print',
  16: 'Owner & Manager Dashboard: role gate, KPIs + splits, drill-down + Gemini, Pro lock',
  17: 'Per-branch Services & Pricing + payment line on Room View cards',
  18: 'Hotfix: room release after End Therapy, assign lock, Unassigned lanes, compact KPIs',
  19: 'Biometric receiver: handshake, heartbeat, device lock, replay / duplicate / rate limits, no biometrics'
};
const record = (name, ok, detail = '', note = '') => results.push({ tenant: curTenant, area: curArea, name, ok, detail, note });
async function check(name, fn, onFailLoc = '', opts = {}) {
  try { const note = await fn(); record(name, true, '', typeof note === 'string' ? note : ''); }
  catch (e) {
    const d = e && e.message ? e.message.split('\n').slice(0, 6).join(' | ') : String(e);
    if (opts.known) { results.push({ tenant: curTenant, area: curArea, name, ok: true, warn: true, detail: d + (onFailLoc ? `  [@ ${onFailLoc}]` : ''), note: '' }); return; }  // reported, not counted as FAIL
    record(name, false, d + (onFailLoc ? `  [@ ${onFailLoc}]` : ''));
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const unhandled = [];
process.on('unhandledRejection', e => unhandled.push(e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e)));

/* ------------------------------------------------------------------ build both tenants (dummy creds, temp dir) */
const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const DUMMY_URL = 'https://test.supabase.co';
/* NOTE: scripts/build.mjs validates the anon key as a JWT (role=anon, ref inside URL) — a bare 'test-key' is
   rejected by that validation, so a structurally valid dummy JWT is used instead. */
const DUMMY_KEY = [b64u({ alg: 'HS256', typ: 'JWT' }), b64u({ role: 'anon', ref: 'test' }), 'dummysig'].join('.');
const saved = { u: process.env.SUPABASE_URL, k: process.env.SUPABASE_ANON_KEY };
process.env.SUPABASE_URL = DUMMY_URL; process.env.SUPABASE_ANON_KEY = DUMMY_KEY;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-today-'));
const builds = {};
for (const t of TENANTS) {
  const out = path.join(TMP, t);
  try { build({ tenant: t, outDir: out, quiet: true }); builds[t] = { out }; }
  catch (e) { builds[t] = { err: e.message }; }
}
if (saved.u === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = saved.u;
if (saved.k === undefined) delete process.env.SUPABASE_ANON_KEY; else process.env.SUPABASE_ANON_KEY = saved.k;

/* ------------------------------------------------------------------ mirror of public.bookings CHECK constraints
   Source: supabase/migrations (0003 bookings, 20261124000100, 20261125000100, 20261126/27 refinements, and
   20261201000100_fix_bookings_check_midnight.sql). mode 'pre'  = live DB BEFORE the midnight fix: the unnamed 0003 check
   "bookings_check" (end_min > start_min AND end_min <= 1440) is still enforced. mode 'post' = after the fix migration. */
function validateBooking(r, mode = 'post') {
  const bad = n => `new row for relation "bookings" violates check constraint "${n}"`;
  if (mode === 'pre') { if (!(r.end_min > r.start_min && r.end_min <= 1440)) return bad('bookings_check'); }
  else if (!(r.end_min > r.start_min && r.end_min <= 1470)) return bad('bookings_end_after_start');
  if (!(r.kind !== 'hold' || (r.token && r.expires_at))) return bad('bookings_check1');
  if (!(r.end_min > 0 && r.end_min <= 1470)) return bad('bookings_end_min_check');
  if (!(r.duration > 0)) return bad('bookings_duration_check');
  if (!(r.price >= 0)) return bad('bookings_price_check');
  if (!(r.start_min >= 0 && r.start_min <= 1439)) return bad('bookings_start_min_check');
  if (!['pending', 'cash', 'card', 'upi', 'upi2', 'membership'].includes(r.payment_method)) return bad('bookings_payment_method_check');
  if (!((r.discount_amt || 0) >= 0 && (r.discount_amt || 0) <= (r.price || 0) + (r.addon_amt || 0))) return bad('bookings_discount_max');
  if (!((r.addon_amt || 0) === 0 || r.addon_text)) return bad('bookings_addon_described');
  if (!(!r.therapist_id_2 || !r.therapist_id || r.therapist_id_2 !== r.therapist_id)) return bad('bookings_th2_not_same');
  return null;
}

/* ------------------------------------------------------------------ fake DOM + mocked Supabase */
function makeEl(id) {
  const cls = new Set();
  const el = {
    id, value: '', innerHTML: '', innerText: '', textContent: '', className: '', checked: false, disabled: false,
    readOnly: false, style: {}, dataset: {}, children: [], listeners: {}, tagName: 'DIV', isConnected: true,
    classList: {
      add: (...c) => c.forEach(x => cls.add(x)), remove: (...c) => c.forEach(x => cls.delete(x)),
      toggle: (c, f) => { const w = f === undefined ? !cls.has(c) : !!f; w ? cls.add(c) : cls.delete(c); return w; },
      contains: c => cls.has(c)
    },
    addEventListener(t, f) { (el.listeners[t] = el.listeners[t] || []).push(f); },
    removeEventListener() {}, appendChild(c) { el.children.push(c); return c; }, insertBefore(c) { el.children.push(c); return c; },
    insertAdjacentHTML() {}, remove() { el.removed = true; }, closest() { return el._closest || null; },
    querySelector() { return null; }, querySelectorAll() { return []; }, focus() {}, select() {}, click() {},
    scrollIntoView() {}, setAttribute() {}, getAttribute() { return null; }
  };
  return el;
}

function makeSandbox(tenant) {
  const dir = builds[tenant].out;
  const dom = { map: new Map(), cells: new Map(), created: [] };
  const getEl = id => { if (!dom.map.has(id)) dom.map.set(id, makeEl(id)); return dom.map.get(id); };
  const mock = { calls: [], handler: () => ({ data: [], error: null }), rpc: () => ({ data: 'ok', error: null }),
                 rows: {}, constraints: 'post', rescheduleTo: null, rls: true };
  /* Row-level model of public.bookings for seeded rows: UPDATEs and the adjust/reschedule RPCs are validated against the
     mirrored CHECK constraints and rejected exactly like Postgres would. */
  const dbRpc = (name, a) => {
    const row = mock.rows[a.p_booking_id]; if (!row) return undefined;
    if (name === 'update_booking_guest_name') {      // mirrors 20261202000200_booking_name_and_notes_rpcs.sql
      const v = String(a.p_name || '').trim(); if (!v || v.length > 100) return { data: 'invalid', error: null };
      row.name = v; return { data: 'ok', error: null };
    }
    if (name === 'update_booking_notes') {
      const v = String(a.p_notes || '').trim() || 'None'; if (v.length > 2000) return { data: 'invalid', error: null };
      row.notes = v; return { data: 'ok', error: null };
    }
    if (name === 'update_booking_billing') {          // (simplified) 20261127000100 Part 12
      if ((row.status || 'confirmed') !== 'confirmed') return { data: 'not_confirmed', error: null };
      const merged = { ...row, payment_method: a.p_payment_method ?? row.payment_method, addon_amt: a.p_addon_amt ?? row.addon_amt, addon_text: a.p_addon_text || row.addon_text, discount_amt: a.p_discount_amt ?? row.discount_amt };
      const v = validateBooking(merged, mock.constraints); if (v) return { data: null, error: { message: v } };
      Object.assign(row, merged); return { data: 'ok', error: null };
    }
    if (name === 'mark_booking_upgrade_pending') {   // mirrors supabase/migrations/20261202000100_mark_booking_upgrade_pending.sql
      if ((row.status || 'confirmed') !== 'confirmed') return { data: 'not_confirmed', error: null };
      if (row.payment_method === 'membership') return { data: 'membership_booking', error: null };
      const m = /\[\[PAID:(\d{1,9}):[A-Za-z0-9_]+\]\]/.exec(a.p_notes || ''); const net = row.price + (row.addon_amt || 0) - (row.discount_amt || 0);
      if (!a.p_notes || a.p_notes.length > 2000 || !m || +m[1] < 1 || +m[1] > net) return { data: 'invalid', error: null };
      const v = validateBooking({ ...row, notes: a.p_notes, payment_method: 'pending' }, mock.constraints); if (v) return { data: null, error: { message: v } };
      row.notes = a.p_notes; row.payment_method = 'pending'; return { data: 'ok', error: null };
    }
    let merged;
    if (name === 'adjust_session') merged = { ...row, duration: a.p_duration, end_min: row.start_min + a.p_duration, price: a.p_price };
    else if (name === 'reschedule_booking' && mock.rescheduleTo) merged = { ...row, start_min: a.p_start_min, duration: mock.rescheduleTo.duration, end_min: a.p_start_min + mock.rescheduleTo.duration, price: mock.rescheduleTo.price };
    else return undefined;
    const v = validateBooking(merged, mock.constraints);
    if (v) return { data: null, error: { message: v } };
    Object.assign(row, merged); return { data: 'ok', error: null };
  };

  const builder = table => {
    const ops = [];
    const settle = () => {
      const upd = ops.find(o => o[0] === 'update');
      /* Live v2 RLS (migration 0008): authenticated staff may UPDATE bookings.status ONLY — everything else must go through
         SECURITY DEFINER rpcs. The legacy (Thalasso) database is not described in this repo, so it is left permissive. */
      if (table === 'bookings' && upd && mock.rls && ctx.APP_CONFIG && ctx.APP_CONFIG.backend === 'v2' && Object.keys(upd[1]).some(k => k !== 'status'))
        return Promise.resolve({ data: null, error: { message: 'permission denied for table bookings' } });
      if (table === 'bookings' && upd) {
        const eq = ops.find(o => o[0] === 'eq' && o[1] === 'id'); const row = eq && mock.rows[eq[2]];
        if (row) { const v = validateBooking({ ...row, ...upd[1] }, mock.constraints); if (v) return Promise.resolve({ data: null, error: { message: v } }); Object.assign(row, upd[1]); }
      }
      return Promise.resolve(mock.handler(table, ops));
    };
    const b = new Proxy({}, {
      get(_, k) {
        if (k === 'then') { const p = settle(); return p.then.bind(p); }
        if (k === 'single' || k === 'maybeSingle') return () => { ops.push([k]); return settle().then(r => ({ ...r, data: Array.isArray(r.data) ? r.data[0] : r.data })); };
        return (...a) => { ops.push([String(k), ...a]); if (k === 'update' || k === 'insert' || k === 'upsert' || k === 'delete') mock.calls.push({ table, op: String(k), args: a, ops }); return b; };
      }
    });
    return b;
  };
  const sb = {
    from: builder,
    rpc: (name, args) => { mock.calls.push({ rpc: name, args }); const r = dbRpc(name, args || {}); return Promise.resolve(r !== undefined ? r : mock.rpc(name, args)); },
    auth: { getSession: async () => ({ data: { session: {} } }), getUser: async () => ({ data: { user: { email: 'verify@test' } } }), signOut: async () => ({}) },
    channel() { const c = { on() { return c; }, subscribe() { return c; } }; return c; }
  };

  const document = {
    getElementById: getEl,
    querySelector: sel => { const m = /^#(bk-panels-.+) td$/.exec(sel); if (m) { if (!dom.cells.has(m[1])) dom.cells.set(m[1], makeEl(m[1] + '-td')); return dom.cells.get(m[1]); } return null; },
    querySelectorAll: () => [], createElement: tag => { const e = makeEl('(new ' + tag + ')'); e.tagName = tag.toUpperCase(); dom.created.push(e); return e; },
    body: makeEl('body'), addEventListener() {}, removeEventListener() {}
  };
  const dialogs = { alerts: [], confirms: [] };
  const ctx = {
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, Intl, document,
    supabase: { createClient: () => sb }, location: { hash: '', pathname: '/' }, history: { replaceState() {} },
    alert: m => dialogs.alerts.push(String(m)), confirm: m => { dialogs.confirms.push(String(m)); return true; }, prompt: () => null,
    Blob: class { constructor(parts) { this.text = parts.join(''); } },
    URL: { createObjectURL: b => { ctx.__lastBlob = b; return 'blob:verify'; } },
    navigator: { userAgent: 'verify' }, localStorage: { getItem: () => null, setItem() {} }
  };
  ctx.addEventListener = () => {}; ctx.removeEventListener = () => {};
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(dir, 'config.js'), 'utf8'), ctx, { filename: 'dist/config.js' });
  vm.runInContext(fs.readFileSync(path.join(dir, 'app.js'), 'utf8'), ctx, { filename: 'dist/app.js' });
  const run = code => vm.runInContext(code, ctx);
  /* tests temporarily stub some app functions; snapshot originals so reset() can restore them between areas */
  run('globalThis.__orig={};["dvLoad","aFillTherapists","thLoadDir","thLoad","dvGrid","dvList","dvKpi","expLoad","dvOpenRoomPicker","dvJumpToBooking","dvEditOpen","adTherapistsLoad"].forEach(n=>{__orig[n]=globalThis[n]})');
  const setVals = o => Object.entries(o).forEach(([k, v]) => { getEl(k).value = v; });
  const reset = () => { run('for(const n in __orig){globalThis[n]=__orig[n]}'); dom.map.clear(); dom.cells.clear(); dom.created.length = 0; mock.calls.length = 0; dialogs.alerts.length = 0; dialogs.confirms.length = 0; mock.handler = () => ({ data: [], error: null }); mock.rpc = () => ({ data: 'ok', error: null }); mock.rows = {}; mock.constraints = 'post'; mock.rescheduleTo = null; mock.rls = true; run('DV.rows=[];DV.date=null;DV.branch="all";TH.roster=[];TH.bookings=[];TH.cands=[];'); };
  return { ctx, run, getEl, dom, mock, dialogs, setVals, reset, cfg: ctx.APP_CONFIG };
}

/* ------------------------------------------------------------------ shared fixtures */
const pad2 = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const UUID2 = '3f2b9c1e-7a44-4d0e-9b61-0c5d8e2f1a77';
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const bk = (o) => ({ id: 'bk' + Math.random().toString(36).slice(2, 8), kind: 'booking', status: 'confirmed', loc_id: 'x', loc_name: 'X', service_id: 's', service_name: 'Test Therapy (60 Mins)',
  duration: 60, price: 1000, addon_amt: 0, discount_amt: 0, payment_method: 'cash', notes: 'None', name: 'Guest One', phone: '9876543210',
  therapist_id: null, therapist_name: null, therapist_id_2: null, room_no: null, source: 'walk-in', ref: 'REF1', date: ymd(new Date()), ...o,
  end_min: (o.start_min || 0) + (o.duration || 60) });

/* upgrade persistence now goes through the rpc, never a direct bookings.update */
const upgradeWrite = S => { const c = S.mock.calls.find(x => x.rpc === 'mark_booking_upgrade_pending'); return c ? { args: [{ notes: c.args.p_notes, payment_method: 'pending' }] } : undefined; };
const directBookingUpdates = S => S.mock.calls.filter(c => c.table === 'bookings' && c.op === 'update');

/* ================================================================== AREA 1 — wiring audit */
async function area1(t, S) {
  curArea = 1;
  const html = fs.readFileSync(path.join(builds[t].out, 'index.html'), 'utf8');
  const inlineDefs = new Set();
  for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) for (const f of m[1].matchAll(/function\s+([\w$]+)/g)) inlineDefs.add(f[1]);
  const lineAt = (s, idx) => s.slice(0, idx).split('\n').length;
  const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'new', 'await', 'async']);
  const refs = [];            // {fn, where}
  const idRefs = [];          // {id, where, guarded}
  const stripTpl = s => s.replace(/\$\{[^}]*\}/g, '');
  const scanHandlers = (text, label, lines) => {
    for (const m of text.matchAll(/\bon(click|change|dblclick|input)\s*=\s*(?:\\)?"([^"]*)"/g)) {
      const body = stripTpl(m[2]);
      for (const c of body.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g))
        if (!KEYWORDS.has(c[1])) refs.push({ fn: c[1], where: `${label}:${lines ? lineAt(text, m.index) : lineAt(text, m.index)}`, ev: 'on' + m[1] });
    }
  };
  scanHandlers(html, `${t}/dist/index.html`);
  const htmlIds = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
  for (const m of html.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) idRefs.push({ id: m[1], where: `${t}/dist/index.html:${lineAt(html, m.index)}` });
  const jsStaticIds = new Set();
  for (const s of SRC) {
    const text = s.lines.join('\n');
    scanHandlers(text, s.file);
    for (const m of text.matchAll(/\bid=\\?"([A-Za-z][\w-]*)\\?"/g)) jsStaticIds.add(m[1]);
    for (const m of text.matchAll(/\.id\s*=\s*['"]([A-Za-z][\w-]*)['"]/g)) jsStaticIds.add(m[1]);   // el.id = 'x' (created on demand)
    s.lines.forEach((ln, i) => {
      for (const m of ln.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        const guarded = /\bif\s*\(.*getElementById|getElementById\([^)]*\)\s*(\?|&&|\|\|)|\?\.|\(\s*!?\s*(el|wrap|btn|box|row|lbl|sel|note|cnt)\b/.test(ln);
        idRefs.push({ id: m[1], where: `${s.file}:${i + 1}`, guarded });
      }
    });
  }
  await check('every onclick/onchange/ondblclick/oninput target function exists in global scope', () => {
    const bad = [], seen = new Set();
    for (const r of refs) {
      if (inlineDefs.has(r.fn)) continue;
      const ty = S.run(`typeof ${r.fn}`);
      if (ty !== 'function') { const k = r.fn + r.where; if (!seen.has(k)) { seen.add(k); bad.push(`${r.fn}() [${r.ev}] referenced at ${r.where} but typeof=${ty}`); } }
    }
    assert.equal(bad.length, 0, `${bad.length} broken handler ref(s): ` + bad.slice(0, 12).join('; '));
    return `${refs.length} handler call-refs checked (${new Set(refs.map(r => r.fn)).size} distinct functions)`;
  });
  const seenId = new Set();
  const missingHard = [], missingGuarded = [], jsOnly = [];
  for (const r of idRefs) {
    if (htmlIds.has(r.id)) continue;
    const k = r.id + '@' + r.where; if (seenId.has(k)) continue; seenId.add(k);
    if (jsStaticIds.has(r.id)) jsOnly.push(r); else if (r.guarded) missingGuarded.push(r); else missingHard.push(r);
  }
  await check('every static document.getElementById(\'…\') id exists in dist/index.html', () => {
    assert.equal(missingHard.length, 0, `${missingHard.length} id(s) not in dist/index.html (unguarded): ` + missingHard.slice(0, 15).map(r => `#${r.id} @ ${r.where}`).join('; '));
    const notes = [];
    if (jsOnly.length) notes.push(`${new Set(jsOnly.map(r => r.id)).size} id(s) exist only in JS-generated markup (ok): ` + [...new Set(jsOnly.map(r => '#' + r.id))].slice(0, 8).join(', '));
    if (missingGuarded.length) notes.push(`${missingGuarded.length} missing-but-guarded ref(s): ` + missingGuarded.slice(0, 6).map(r => `#${r.id}@${r.where}`).join(', '));
    return `${idRefs.length} static getElementById refs checked. ` + notes.join(' | ');
  });
  await check('ids defined in dist/index.html are unique (no duplicate ids)', () => {
    const all = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
    const dup = all.filter((x, i) => all.indexOf(x) !== i);
    assert.equal(dup.length, 0, 'duplicate ids: ' + [...new Set(dup)].join(', '));
  });
}

/* ================================================================== AREA 2 — booking form */
async function area2(t, S) {
  curArea = 2; S.reset();
  const { run, getEl, mock, dialogs } = S;
  const branches = S.cfg.branches, b0 = branches[0], b1 = branches[1] || branches[0];
  const html = fs.readFileSync(path.join(builds[t].out, 'index.html'), 'utf8');
  const today = new Date();
  await check('no duplicate branch dropdown in booking form (#aLoc absent from dist/index.html)', () => {
    assert.ok(!/\sid="aLoc"/.test(html), 'dist/index.html still contains <… id="aLoc"> (duplicate branch selector)');
    assert.ok(/\sid="dvBranch"/.test(html), '#dvBranch (top selector) missing');
  });
  await check('aLocId() reads #dvBranch (and falls back to first branch for "all")', () => {
    getEl('dvBranch').value = b1.id; assert.equal(run('aLocId()'), b1.id);
    getEl('dvBranch').value = 'all'; assert.equal(run('aLocId()'), b0.id, 'with "all" expected first branch');
  }, defLine('aLocId'));
  await check('#aBranchLabel renders "Booking for: <Branch> · <Today>"', () => {
    getEl('dvBranch').value = b1.id; run('aUpdateBranchLabel()');
    const txt = getEl('aBranchLabel').innerText;
    assert.ok(txt.startsWith('Booking for: ' + b1.name + ' · '), `got "${txt}"`);
    assert.ok(txt.includes(String(today.getFullYear())) && txt.includes(pad2(today.getDate())), `date part wrong in "${txt}"`);
    return txt;
  }, defLine('aUpdateBranchLabel'));
  await check('dvInitPickers() locks #aDate to today and hides it', () => {
    run('dvInitPickers()');
    const a = getEl('aDate');
    assert.equal(a.value, ymd(today)); assert.equal(a.readOnly, true); assert.equal(a.style.display, 'none');
  }, defLine('dvInitPickers'));
  await check('dvAddBooking() saves for TODAY even when #dvDate = yesterday', async () => {
    S.reset();
    const y = new Date(today); y.setDate(y.getDate() - 1);
    const menu = run(`menuFor(${JSON.stringify(b0.id)})`); const svc = menu[0], opt = svc.options[0];
    const start = run(`openOf(${JSON.stringify(b0.id)})`) + 30;
    S.setVals({ dvBranch: b0.id, dvDate: ymd(y), aDate: ymd(y), aSrv: `${svc.id}|${opt.duration}|${opt.price}`,
      aTime: pad2(Math.floor(start / 60)) + ':' + pad2(start % 60), aName: 'Verify Guest', aPhone: '9876543210', aSource: 'walk-in', aPayMethod: 'cash' });
    run('dvLoad = async function(){}');            // isolate: we only inspect the write
    mock.rpc = (n) => n === 'staff_create_booking' ? { data: { status: 'ok', id: 'new1', ref: 'R1' }, error: null } : { data: 'ok', error: null };
    mock.handler = (table, ops) => ({ data: table === 'bookings' ? { id: 'new1' } : [], error: null });
    const btn = makeEl('btn');
    await run('dvAddBooking')(btn);
    const rpc = mock.calls.find(c => c.rpc === 'staff_create_booking');
    const ins = mock.calls.find(c => c.table === 'bookings' && c.op === 'insert');
    const saved = rpc ? rpc.args.p_date : ins ? ins.args[0].date : undefined;
    assert.ok(saved !== undefined, 'no booking write observed; alerts=' + JSON.stringify(dialogs.alerts));
    assert.equal(saved, ymd(today), `booking written for "${saved}" but today is "${ymd(today)}" (dvDate was ${ymd(y)})`);
    return (rpc ? 'v2 rpc staff_create_booking' : 'legacy insert') + ' wrote date ' + saved;
  }, defLine('dvAddBooking'));
}

/* ================================================================== AREA 3 — Room View */
async function area3(t, S) {
  curArea = 3; S.reset();
  const { run, getEl } = S;
  const b0 = S.cfg.branches[0]; const open = run(`openOf(${JSON.stringify(b0.id)})`); const k = run(`capOf(${JSON.stringify(b0.id)})`);
  const rows = [
    bk({ id: 'A1', loc_id: b0.id, name: 'Aarti Shah', start_min: 915, duration: 60, room_no: 1, payment_method: 'card', therapist_name: 'Mahi' }),
    bk({ id: 'A2', loc_id: b0.id, name: 'Bina Rao', start_min: 940, duration: 60, room_no: 1, payment_method: 'cash', therapist_name: 'Anjali' }),
    bk({ id: 'U1', loc_id: b0.id, name: 'Chitra Jain', start_min: 990, duration: 60, room_no: null, payment_method: 'pending' }),
    bk({ id: 'P1', loc_id: b0.id, name: 'Divya Nair', start_min: 1020, duration: 90, room_no: Math.min(2, k), payment_method: 'pending' })
  ];
  S.setVals({ dvBranch: b0.id });
  run(`DV.date=${JSON.stringify(ymd(new Date()))};DV.branch=${JSON.stringify(b0.id)};DV.rows=${JSON.stringify(rows)}`);
  run('dvGrid()');
  const g = getEl('dvGrid').innerHTML;
  await check('Unassigned column renders BEFORE Room 1', () => {
    const iu = g.indexOf('>Unassigned<'), ir = g.indexOf('>Room 1');
    assert.ok(iu > -1 && ir > -1, `header missing (Unassigned@${iu}, Room 1@${ir})`);
    assert.ok(iu < ir, `Unassigned header at ${iu} comes after Room 1 at ${ir}`);
    const bu = g.indexOf("data-bid=\"U1\""), br = g.indexOf("dvCardClick('A1'");
    assert.ok(bu > -1 && br > -1 && bu < br, 'unassigned block is not in a column left of the room-1 block');
  }, defLine('dvGrid'));
  await check('side-by-side flex columns (Time + Unassigned + N rooms), no stacked table', () => {
    assert.ok(!g.includes('<table'), 'single-branch Room View rendered a <table> (expected flex)');
    const flexRows = (g.match(/display:flex;width:100%/g) || []).length;
    assert.ok(flexRows >= 2, `expected header-row + body-row flex containers, found ${flexRows}`);
    const dataCols = (g.match(/flex:1;min-width:140px;position:relative/g) || []).length;
    assert.equal(dataCols, k + 1, `expected ${k + 1} data columns (Unassigned + ${k} rooms), found ${dataCols}`);
    assert.ok(g.includes('width:76px;flex-shrink:0'), 'Time column (76px) missing');
    return `${dataCols} data columns + Time column`;
  }, defLine('dvGrid'));
  const blocks = [...g.matchAll(/position:absolute;top:(-?\d+)px;left:3px;right:3px;height:(\d+)px;[\s\S]*?(?:dvCardClick|dvUnassignedClick)\('([^']+)'/g)]
    .map(m => ({ id: m[3], top: +m[1], h: +m[2] }));
  await check('block top = (start_min − openMin) × 2 and height ≈ duration × 2 (staggered 15:15 + 15:40, 90m, unassigned)', () => {
    assert.equal(blocks.length, rows.length, `parsed ${blocks.length}/${rows.length} blocks`);
    const bad = [], notes = [];
    for (const r of rows) {
      const b = blocks.find(x => x.id === r.id); const eTop = (r.start_min - open) * 2;
      const eH = Math.max(r.duration * 2 - 2, 24);
      if (b.top !== eTop) bad.push(`${r.id}: top ${b.top}px, expected ${eTop}px`);
      if (b.h !== eH) bad.push(`${r.id}: height ${b.h}px, expected ${eH}px`);
      if (b.h !== r.duration * 2) notes.push(`${r.id}:${b.h}px`);
    }
    assert.equal(bad.length, 0, bad.join('; '));
    return `NOTE: height is duration×2 − 2px by design (1px gap between back-to-back blocks) [${notes.join(' ')}]. 15:15→top ${(915 - open) * 2}px, 15:40→top ${(940 - open) * 2}px`;
  }, defLine('dvGrid'));
  await check('duration badge (60m / 90m) and PENDING badge render', () => {
    assert.ok(g.includes('>60m<') || /60m<\/span>/.test(g), 'no "60m" badge'); assert.ok(/90m<\/span>/.test(g), 'no "90m" badge');
    const pend = (g.match(/>PENDING</g) || []).length;
    assert.equal(pend, 2, `expected 2 PENDING badges (U1, P1), found ${pend}`);
  }, defLine('dvGrid'));
  await check('unassigned block has onclick=dvUnassignedClick + ondblclick=dvUnassignedDblClick', () => {
    assert.ok(g.includes(`onclick="dvUnassignedClick('U1',this,event)"`), 'missing onclick');
    assert.ok(g.includes(`ondblclick="dvUnassignedDblClick('U1',event)"`), 'missing ondblclick');
  }, defLine('dvUnassignedClick'));
  await check('single-click opens room picker after ~220ms; double-click cancels it and opens the inline Edit drawer', async () => {
    run('globalThis.__ev=[]; dvOpenRoomPicker=(id)=>__ev.push("picker:"+id); dvEditOpen=(id)=>__ev.push("edit:"+id);');
    const e = { stopPropagation() {} };
    run('dvUnassignedClick')('U1', makeEl('x'), e); await sleep(330);
    assert.deepEqual([...S.ctx.__ev], ['picker:U1'], 'single click: ' + JSON.stringify(S.ctx.__ev));
    S.ctx.__ev.length = 0;
    run('dvUnassignedClick')('U1', makeEl('x'), e); run('dvUnassignedDblClick')('U1', e); await sleep(330);
    assert.deepEqual([...S.ctx.__ev], ['edit:U1'], 'double click: ' + JSON.stringify(S.ctx.__ev));
  }, defLine('dvUnassignedDblClick'));
  await check('stacking: Room View is an isolated context (z-index 1); header bar z-30; sticky header z-5 + blocks z-2 stay below; picker z-9999', () => {
    const page = fs.readFileSync(path.join(builds[t].out, 'index.html'), 'utf8');
    assert.match(page, /<div id="dvGridWrap" style="[^"]*position:relative;[^"]*z-index:1;[^"]*">/, '#dvGridWrap lacks position:relative; z-index:1 (no isolated stacking context)');
    assert.match(page, /sticky top-0 z-30 [^"]*">\s*<strong[^>]*>Day View Console/, 'Day View Console bar must be sticky with z-30');
    assert.match(g, /position:sticky;top:0;z-index:5;/, 'Room View column header must be z-index:5');
    const zs = [...g.matchAll(/z-index:(\d+)/g)].map(m => +m[1]);
    assert.ok(Math.max(...zs.filter(z => z !== 10)) <= 5, 'grid z-indexes exceed 5: ' + zs.join(',')); // 10 = NOW line, inside the isolated wrap
    assert.ok(Math.max(...zs) < 30, 'a grid layer (' + Math.max(...zs) + ') could paint above the z-30 header bar');
    assert.match(fs.readFileSync(path.join(JS_DIR, 'room-view.js'), 'utf8'), /position:fixed;z-index:9999/, 'picker must stay z-index 9999');
  }, defLine('dvGrid'));
  await check('dvOpenRoomPicker mounts ONE floating popover (position:fixed, z-index 9999) on document.body; grid layout untouched', () => {
    run('dvOpenRoomPicker=__orig.dvOpenRoomPicker; dvEditOpen=__orig.dvEditOpen');   // undo stubs from the click-timer test
    const docH = S.ctx.document; const handlers = {};
    docH.addEventListener = (t, f) => { handlers[t] = f; }; docH.removeEventListener = (t) => { delete handlers[t]; };
    run(`DV.rows=${JSON.stringify(rows)}; DV.branch=${JSON.stringify(b0.id)}`); run('dvGrid()');
    const before = getEl('dvGrid').innerHTML;
    const anchor = makeEl('anchor'); anchor.getBoundingClientRect = () => ({ left: 300, right: 440, top: 200, bottom: 260 });
    const bodyBefore = docH.body.children.length;
    run('dvOpenRoomPicker')('U1', anchor); run('dvOpenRoomPicker')('U1', anchor);        // twice → still only one
    const pickers = docH.body.children.filter(c => !c.removed && /dv-room-picker/.test(c.className));
    assert.equal(pickers.length, 1, `expected exactly 1 live popover on body, found ${pickers.length}`);
    assert.equal(docH.body.children.length - bodyBefore, 2, 'popover must be appended to document.body');
    const pk = pickers[0];
    assert.ok(/position:fixed/.test(pk.style.cssText) && /z-index:9999/.test(pk.style.cssText), 'not a fixed, z-index 9999 popover: ' + pk.style.cssText);
    assert.equal(anchor.children.length, 0, 'popover was inserted inside the Unassigned block (shifts layout)');
    assert.equal(getEl('dvGrid').innerHTML, before, 'dvGrid markup changed when picker opened');
    for (let r = 1; r <= k; r++) assert.ok(pk.innerHTML.includes('Room ' + r + ' — '), `Room ${r} not listed`);
    assert.ok(/Free/.test(pk.innerHTML), 'no Free status shown');
    assert.ok(pk.innerHTML.includes(`dvAssignRoomFromGrid('U1',3,`), 'free room 3 does not call dvAssignRoomFromGrid');   // rooms 1-2 overlap U1 in the fixture
  }, defLine('dvOpenRoomPicker'));
  await check('room picker lists a clashing room as Busy (no click handler) and closes on outside click / Escape', async () => {
    const docH = S.ctx.document; const handlers = {};
    docH.addEventListener = (t, f) => { handlers[t] = f; }; docH.removeEventListener = (t) => { delete handlers[t]; };
    const clash = bk({ id: 'C1', loc_id: b0.id, start_min: 990, duration: 60, room_no: 1, payment_method: 'cash' });
    run(`DV.rows=${JSON.stringify([...rows, clash])}`);
    const anchor = makeEl('anchor2'); anchor.getBoundingClientRect = () => ({ left: 10, right: 100, top: 10, bottom: 50 });
    run('dvOpenRoomPicker')('U1', anchor); const pk = docH.body.children.filter(c => !c.removed).pop();
    assert.ok(/Room 1 — Busy/.test(pk.innerHTML), 'Room 1 should be Busy'); assert.ok(!pk.innerHTML.includes(`dvAssignRoomFromGrid('U1',1,`), 'busy room is still clickable');
    await sleep(30); assert.ok(handlers.click && handlers.keydown, 'outside-click / Escape handlers not registered');
    pk.contains = () => false; handlers.click({ target: {} });
    assert.equal(pk.removed, true, 'outside click did not close popover');
    run('dvOpenRoomPicker')('U1', anchor); const pk2 = docH.body.children.filter(c => !c.removed).pop(); await sleep(30);
    handlers.keydown({ key: 'Escape' }); assert.equal(pk2.removed, true, 'Escape did not close popover');
    run('dvOpenRoomPicker')('U1', anchor); const pk3 = docH.body.children.filter(c => !c.removed).pop();
    S.mock.rpc = () => ({ data: 'ok', error: null }); run('dvLoad = async function(){}');
    await run('dvAssignRoomFromGrid')('U1', 2, pk3);
    assert.equal(pk3.removed, true, 'choosing a room did not close popover');
    assert.ok(S.mock.calls.some(c => c.rpc === 'assign_room' && c.args.p_room === 2 && c.args.p_booking_id === 'U1'), 'assign_room(U1, 2) not called');
  }, defLine('dvCloseRoomPicker'));
}

/* ================================================================== AREA 4 — 2nd therapist name */
async function area4(t, S) {
  curArea = 4; S.reset();
  const { run, getEl, mock } = S; const b0 = S.cfg.branches[0].id;
  const today = ymd(new Date());
  const rowsDb = [bk({ id: 'T1', loc_id: b0, start_min: 800, duration: 60, room_no: 1, therapist_id: 'tid-mahi', therapist_name: 'Mahi', therapist_id_2: UUID2, payment_method: 'cash' })];
  mock.handler = (table, ops) => {
    if (table === 'bookings') return { data: JSON.parse(JSON.stringify(rowsDb)), error: null };
    if (table === 'therapist_days') return { data: [{ id: 'd1', therapist_id: 'tid-mahi', arrival_min: 660, shift_end_min: null, on_leave: false, seq: 1, therapists: { name: 'Mahi' } },
      { id: 'd2', therapist_id: UUID2, arrival_min: 660, shift_end_min: null, on_leave: false, seq: 2, therapists: { name: 'Anjali' } }], error: null };
    if (table === 'therapists') return { data: [{ id: 'tid-mahi', name: 'Mahi' }, { id: UUID2, name: 'Anjali' }, { id: 'tid-other-branch', name: 'Priya' }], error: null };
    return { data: [], error: null };
  };
  S.setVals({ dvDate: today, dvBranch: b0 });
  run('globalThis.__ord=[]; globalThis.__o={thLoad,dvGrid,dvList,dvKpi,expLoad};');
  run(`thLoad=async function(){__ord.push('thLoad:start');await new Promise(r=>setTimeout(r,40));await __o.thLoad();__ord.push('thLoad:end')};
       dvGrid=function(){__ord.push('dvGrid');return __o.dvGrid()}; dvList=function(){__ord.push('dvList');return __o.dvList()}; expLoad=async function(){}`);
  await run('dvLoad')();
  const ord = [...S.ctx.__ord];
  await check('dvLoad() awaits thLoad() before dvGrid()/dvList()', () => {
    const iEnd = ord.indexOf('thLoad:end'), iG = ord.indexOf('dvGrid'), iL = ord.indexOf('dvList');
    assert.ok(iEnd > -1 && iG > -1 && iL > -1, 'sequence incomplete: ' + ord.join(' > '));
    assert.ok(iEnd < iG && iEnd < iL, 'render ran before roster finished: ' + ord.join(' > '));
    return ord.join(' > ');
  }, lineOf('await thLoad();'));
  run('dvGrid=__o.dvGrid; dvList=__o.dvList; thLoad=__o.thLoad');
  await check('therapist_id_2 shows the NAME (never the UUID) in booking table, Room View and CSV', () => {
    const list = getEl('dvList').innerHTML, grid = getEl('dvGrid').innerHTML;
    run('dvCsv()'); const csv = S.ctx.__lastBlob.text;
    for (const [where, txt] of [['dvList', list], ['dvGrid', grid], ['dvCsv', csv]]) {
      assert.ok(txt.includes('Anjali'), `${where}: 2nd therapist name "Anjali" not rendered`);
      assert.ok(!txt.includes(UUID2), `${where}: raw UUID leaked`);
    }
  }, defLine('dvList'));
  await check('dvLoad()/thLoad() fills TH.therapistMap from the therapists table (all branches)', () => {
    const m = run('TH.therapistMap');
    assert.equal(m[UUID2], 'Anjali'); assert.equal(m['tid-other-branch'], 'Priya', 'other-branch therapist missing from global map');
  }, lineOf('TH.therapistMap[t.id]'));
  await check('therapistNameById(): roster first, then global map, else "Unknown Therapist" (never the UUID)', () => {
    run(`TH.roster=[{therapist_id:'r1',name:'RosterName'}]; TH.therapistMap={r1:'MapName',m1:'MapOnly'}`);
    assert.equal(run("therapistNameById('r1')"), 'RosterName'); assert.equal(run("therapistNameById('m1')"), 'MapOnly');
    assert.equal(run(`therapistNameById(${JSON.stringify(UUID2)})`), 'Unknown Therapist'); assert.equal(run('therapistNameById(null)'), '');
  }, defLine('therapistNameById'));
  await check('"All branches" / past date (roster empty): 2nd therapist resolves via global map in table, Room View and CSV', () => {
    run(`TH.roster=[]; TH.therapistMap={${JSON.stringify(UUID2)}:'Anjali'}; DV.rows=${JSON.stringify(rowsDb)}; DV.branch=${JSON.stringify(b0)}`);
    run('dvList()'); run('dvGrid()'); run('dvCsv()');
    for (const [w, txt] of [['dvList', getEl('dvList').innerHTML], ['dvGrid', getEl('dvGrid').innerHTML], ['dvCsv', S.ctx.__lastBlob.text]]) {
      assert.ok(txt.includes('Anjali'), w + ': name not resolved via map'); assert.ok(!txt.includes(UUID2), w + ': raw UUID leaked');
    }
  }, defLine('dvList'));
  await check('truly unknown 2nd therapist shows "Unknown Therapist", never a raw UUID (table + CSV)', () => {
    run(`TH.roster=[]; TH.therapistMap={}; DV.rows=${JSON.stringify(rowsDb)}`);
    run('dvList()'); run('dvGrid()'); run('dvCsv()');
    for (const [w, txt] of [['dvList', getEl('dvList').innerHTML], ['dvGrid', getEl('dvGrid').innerHTML], ['dvCsv', S.ctx.__lastBlob.text]]) assert.ok(!txt.includes(UUID2), w + ': raw UUID leaked');
    assert.ok(getEl('dvList').innerHTML.includes('Unknown Therapist') && S.ctx.__lastBlob.text.includes('Unknown Therapist'));
  }, lineOf('function therapistNameById'));
  await check('booking with only a 2nd therapist (no primary) renders "2nd: <name>" instead of "unassigned"', () => {
    run(`TH.roster=[{therapist_id:${JSON.stringify(UUID2)},name:'Anjali'}]; DV.rows=${JSON.stringify([{ ...rowsDb[0], therapist_id: null, therapist_name: null }])}`);
    run('dvList()'); const h = getEl('dvList').innerHTML;
    assert.ok(h.includes('2nd: Anjali'), 'expected "2nd: Anjali"'); assert.ok(!h.includes('unassigned'), 'still shows "unassigned"');
  }, lineOf('const therCell'));
  /* ---- type-to-search 2nd therapist (New Booking form + inline row picker) ---- */
  const th = (id, name, arr) => ({ therapist_id: id, arrival_min: arr, shift_end_min: null, on_leave: false, seq: 0, therapists: { name } });
  const rosterDb = [th('t-priya', 'Priya', 600), th('t-pria', 'Pria', 600), th('t-anjali', 'Anjali', 600), th('t-neha', 'Neha', null), th('t-mahi', 'Mahi', 600)];
  const svc = run(`menuFor(${JSON.stringify(b0)})[0]`);
  const sel = o => S.setVals({ dvBranch: b0, aDate: today, aTime: '12:00', aSrv: `${svc.id}|60|1000`, ...o });
  await check('resolveTherapistByName: exact (case-insensitive) > unique prefix; ambiguous / unknown → error; blank → empty', () => {
    const c = [{ id: '1', name: 'Priya' }, { id: '2', name: 'Pria' }, { id: '3', name: 'Anjali' }];
    assert.equal(run(`resolveTherapistByName('PRIYA', ${JSON.stringify(c)})`).id, '1'); assert.equal(run(`resolveTherapistByName(' anj ', ${JSON.stringify(c)})`).id, '3');
    assert.ok(run(`resolveTherapistByName('pri', ${JSON.stringify(c)})`).err, 'ambiguous prefix must not guess'); assert.ok(run(`resolveTherapistByName('zzz', ${JSON.stringify(c)})`).err);
    assert.equal(run(`resolveTherapistByName('  ', ${JSON.stringify(c)})`).empty, true);
  }, defLine('resolveTherapistByName'));
  S.reset(); mock.handler = (table, ops) => table === 'therapist_days' ? { data: rosterDb, error: null } : table === 'bookings' ? { data: [{ id: 'new1' }], error: null } : { data: [], error: null };
  await check('New Booking: #aTher2 is a text input + <datalist> of ARRIVED, free therapists only (no primary, no not-arrived)', async () => {
    assert.match(fs.readFileSync(path.join(builds[t].out, 'index.html'), 'utf8'), /<input id="aTher2" type="text" list="aTher2List"[^>]*>\s*<datalist id="aTher2List">/);
    sel({ aTher: 't-mahi' }); await run('aFillTherapists2')();
    const names = [...getEl('aTher2List').innerHTML.matchAll(/value="([^"]+)"/g)].map(m => m[1]).sort();
    assert.deepEqual([...names], ['Anjali', 'Pria', 'Priya'], 'datalist = ' + names.join(','));
  }, defLine('aFillTherapists2'));
  await check('typing "priya" (any case) + Add Booking resolves therapist_id_2 (v2: staff_create_booking, legacy: assign_therapist secondary)', async () => {
    sel({ aTher: '', aTher2: 'PRIYA', aName: 'Verify Guest', aPhone: '9876543210', aSource: 'walk-in', aPayMethod: 'cash' });
    run('dvLoad = async function(){}'); await run('aFillTherapists2')();
    mock.rpc = n => n === 'staff_create_booking' ? { data: { status: 'ok', id: 'new1', ref: 'R1' }, error: null } : { data: 'ok', error: null };
    mock.calls.length = 0; await run('dvAddBooking')(makeEl('btn'));
    const v2 = S.run('V2');
    if (v2) { const c = mock.calls.find(x => x.rpc === 'staff_create_booking'); assert.ok(c, 'no create rpc: ' + JSON.stringify(S.dialogs.alerts)); assert.equal(c.args.p_therapist_id_2, 't-priya'); }
    else { const c = mock.calls.find(x => x.rpc === 'assign_therapist' && x.args.p_slot === 'secondary'); assert.ok(c, 'legacy: 2nd therapist never assigned: ' + JSON.stringify(S.dialogs.alerts)); assert.equal(c.args.p_therapist_id, 't-priya'); assert.equal(c.args.p_booking_id, 'new1'); }
  }, defLine('dvAddBooking'));
  await check('typed name that is ambiguous / not arrived blocks the booking with a clear message (nothing saved)', async () => {
    for (const typed of ['pri', 'Neha', 'nobody']) {
      sel({ aTher: '', aTher2: typed, aName: 'Verify Guest', aPhone: '9876543210', aSource: 'walk-in' }); await run('aFillTherapists2')(); mock.calls.length = 0; S.dialogs.alerts.length = 0;
      await run('dvAddBooking')(makeEl('btn'));
      assert.ok(S.dialogs.alerts.length === 1 && !mock.calls.some(x => x.rpc === 'staff_create_booking' || x.op === 'insert'), `"${typed}": ` + JSON.stringify(S.dialogs.alerts) + ' calls=' + mock.calls.length);
    }
  }, defLine('aResolveTher2'));
  await check('blank #aTher2 → booking saved with NO 2nd therapist', async () => {
    sel({ aTher: '', aTher2: '', aName: 'Verify Guest', aPhone: '9876543210', aSource: 'walk-in' }); await run('aFillTherapists2')(); mock.calls.length = 0;
    await run('dvAddBooking')(makeEl('btn'));
    const c = mock.calls.find(x => x.rpc === 'staff_create_booking'); if (c) assert.equal(c.args.p_therapist_id_2, null);
    assert.ok(!mock.calls.some(x => x.rpc === 'assign_therapist' && x.args.p_slot === 'secondary'));
  }, defLine('dvAddBooking'));
  /* inline row picker: type a name → set; clear it → null; roster availability refreshes */
  const nowM = nowMin(), st0 = Math.max(0, nowM - 5);
  const live = { id: 'LV1', loc_id: b0, start_min: st0, duration: 60, therapist_id: 't-mahi', therapist_name: 'Mahi', therapist_id_2: null, room_no: 1, payment_method: 'cash', status: 'confirmed', kind: 'booking' };
  const world = { b: { ...live, end_min: st0 + 60, date: today } };
  const wire = () => {
    S.reset(); S.setVals({ dvDate: today, dvBranch: b0 }); run('expLoad = async function(){}; thLoadDir = async function(){}');
    mock.handler = (table, ops) => table === 'bookings' ? { data: [JSON.parse(JSON.stringify(world.b))], error: null }
      : table === 'therapist_days' ? { data: rosterDb.map(r => ({ ...r, arrival_min: r.arrival_min === null ? null : 0 })), error: null }
      : table === 'therapists' ? { data: rosterDb.map(r => ({ id: r.therapist_id, name: r.therapists.name })), error: null } : { data: [], error: null };
    mock.rpc = (n, a) => { if (n === 'assign_therapist' && a.p_slot === 'secondary') { world.b.therapist_id_2 = a.p_therapist_id; world.b.therapist_name_2 = a.p_therapist_id; } return { data: 'ok', error: null }; };
  };
  const statusOf = id => run(`thStatus(TH.roster.find(r=>r.therapist_id===${JSON.stringify(id)})).label`);
  /* Edit drawer: everything except Therapist 2 keeps its current value */
  const keep = () => S.setVals({ 'es-room-LV1': '1', 'es-th1-LV1': 't-mahi' });
  await check('Edit drawer: Therapist 2 is a type-to-search input + datalist (arrived + free, never the primary); "priya" + Save → therapist_id_2 set, roster shows Priya busy, ledger + Room View re-render', async () => {
    world.b.therapist_id_2 = null; wire(); await run('dvLoad')();
    assert.equal(statusOf('t-priya'), 'Available');
    await run('dvEditOpen')('LV1'); const panel = run('dvDrawerEl').innerHTML;
    assert.ok(/<input id="es-th2-LV1" type="text" list="es-th2-dl-LV1"/.test(panel) && /<datalist id="es-th2-dl-LV1">/.test(panel), 'Therapist 2 is not input+datalist');
    const dl = panel.split('<datalist')[1];
    assert.ok(/value="Priya"/.test(dl) && !/value="Neha"/.test(dl) && !/value="Mahi"/.test(dl), 'datalist should list arrived, free therapists except the primary');
    keep(); getEl('es-th2-LV1').value = 'priya'; await run('dvEditSave')('LV1', makeEl('b'));
    const c = mock.calls.find(x => x.rpc === 'assign_therapist' && x.args.p_slot === 'secondary'); assert.ok(c && c.args.p_therapist_id === 't-priya', 'rpc: ' + JSON.stringify(c) + ' msg=' + getEl('es-msg-LV1').innerText);
    assert.ok(!mock.calls.some(x => x.rpc === 'assign_therapist' && x.args.p_slot === 'primary') && !mock.calls.some(x => x.rpc === 'assign_room'), 'unchanged fields were written');
    assert.equal(run('DV.rows[0].therapist_id_2'), 't-priya'); assert.equal(statusOf('t-priya'), 'Busy / In Session', 'roster tracker did not pick up the assignment');
    assert.ok(getEl('dvList').innerHTML.includes('Mahi &amp; Priya'), 'ledger not re-rendered'); assert.ok(getEl('dvGrid').innerHTML.includes('Mahi &amp; Priya'), 'Room View card not re-rendered');
    assert.equal(run('dvDrawerEl'), null, 'drawer not closed after save');
  }, defLine('dvEditSave'));
  await check('Edit drawer: CLEARING Therapist 2 + Save sets therapist_id_2 = null, re-renders ledger + Room View, roster returns Priya to Available', async () => {
    world.b.therapist_id_2 = 't-priya'; wire(); await run('dvLoad')();
    assert.equal(statusOf('t-priya'), 'Busy / In Session');
    await run('dvEditOpen')('LV1'); assert.match(run('dvDrawerEl').innerHTML, /id="es-th2-LV1"[^>]*value="Priya"/, 'input should be pre-filled with the current 2nd therapist');
    mock.calls.length = 0; keep(); getEl('es-th2-LV1').value = ''; await run('dvEditSave')('LV1', makeEl('b'));
    const c = mock.calls.find(x => x.rpc === 'assign_therapist' && x.args.p_slot === 'secondary');
    assert.ok(c && c.args.p_therapist_id === null, 'expected assign_therapist(null, secondary): ' + JSON.stringify(c));
    assert.equal(run('DV.rows[0].therapist_id_2'), null); assert.equal(statusOf('t-priya'), 'Available', 'roster tracker not refreshed');
    assert.ok(!getEl('dvList').innerHTML.includes('Priya') && !getEl('dvGrid').innerHTML.includes('Priya'), 'ledger / Room View still show Priya');
  }, defLine('dvEditSave'));
  await check('Edit drawer: unknown / ambiguous Therapist 2 name → message inside the drawer, nothing written, no alert()', async () => {
    world.b.therapist_id_2 = null; wire(); await run('dvLoad')(); await run('dvEditOpen')('LV1');
    for (const typed of ['zzz', 'pri', 'Neha']) {
      keep(); getEl('es-th2-LV1').value = typed; getEl('es-msg-LV1').innerText = ''; mock.calls.length = 0; S.dialogs.alerts.length = 0;
      await run('dvEditSave')('LV1', makeEl('b'));
      assert.ok(getEl('es-msg-LV1').innerText && !mock.calls.some(x => x.rpc) && S.dialogs.alerts.length === 0, `"${typed}" → msg="${getEl('es-msg-LV1').innerText}" calls=${mock.calls.length} alerts=${S.dialogs.alerts.length}`);
    }
  }, defLine('dvEditSave'));
  await check('Room View card line 3 and the ledger Therapist column show both therapists ("Mahi & Priya")', () => {
    world.b.therapist_id_2 = 't-priya'; wire();
    run(`DV.date=${JSON.stringify(today)}; DV.branch=${JSON.stringify(b0)}; DV.rows=[${JSON.stringify(world.b)}]; TH.roster=[]; TH.therapistMap={'t-priya':'Priya'}`); run('dvList()'); run('dvGrid()');
    assert.ok(getEl('dvList').innerHTML.includes('>Mahi &amp; Priya<'), 'ledger: ' + getEl('dvList').innerHTML.slice(0, 200));
    assert.ok(getEl('dvGrid').innerHTML.includes('<div class="dv-cl3">Mahi &amp; Priya</div>'), 'card line 3 missing');
  }, defLine('dvList'));
}

/* ================================================================== AREA 5 — Excel table + name edit */
async function area5(t, S) {
  curArea = 5; S.reset();
  const { run, getEl, mock } = S; const b0 = S.cfg.branches[0].id;
  const rows = [bk({ id: 'X1', loc_id: b0, start_min: 700, name: 'Original Name', therapist_name: 'Mahi', room_no: 1, payment_method: 'cash', client_code: '1234' }),
                bk({ id: 'X2', loc_id: b0, start_min: 780, name: 'Second Guest', payment_method: 'pending' })];
  run(`DV.date=${JSON.stringify(ymd(new Date()))};DV.branch=${JSON.stringify(b0)};DV.rows=${JSON.stringify(rows)};TH.roster=[]`);
  run('dvList()');
  const h = getEl('dvList').innerHTML;
  await check('dvList renders a READ-ONLY <table> with id="bk-{id}" per booking (no <input>, <select>, <textarea> or <button>)', () => {
    assert.ok(h.includes('<table'), 'no <table>');
    for (const id of ['X1', 'X2']) assert.ok(h.includes(`<tr id="bk-${id}"`), `missing <tr id="bk-${id}">`);
    assert.ok(!/<input|<select|<textarea|<button/.test(h), 'ledger still contains edit controls');
    assert.ok(!h.includes('bk-panels-'), 'ledger still has inline panel rows');
  }, defLine('dvList'));
  await check('exactly the 8 ledger columns in order: Time · Guest Name · Number · Therapy · Room · Therapist · Payment · Payment Mode', () => {
    const heads = [...h.matchAll(/<th [^>]*>([^<]*)<\/th>/g)].map(m => m[1]);
    assert.deepEqual(heads, ['Time', 'Guest Name', 'Number', 'Therapy', 'Room', 'Therapist', 'Payment', 'Payment Mode']);
    const tds = (h.match(/<tr id="bk-X1"[\s\S]*?<\/tr>/) || [''])[0].match(/<td /g) || []; assert.equal(tds.length, 8, `row has ${tds.length} <td>, expected 8`);
  }, defLine('dvList'));
  await check('ledger row values: number, room / Unassigned, therapist, amount paid / pending, payment mode', () => {
    const r1 = (h.match(/<tr id="bk-X1"[\s\S]*?<\/tr>/) || [''])[0], r2 = (h.match(/<tr id="bk-X2"[\s\S]*?<\/tr>/) || [''])[0];
    for (const x of ['>Original Name', '>9876543210<', '>Room 1<', '>Mahi<', run('money(1000)'), '>Cash<']) assert.ok(r1.includes(x), 'X1 row lacks ' + x);
    for (const x of ['Unassigned', run('money(1000)') + ' Pending', '>Pending<']) assert.ok(r2.includes(x), 'X2 row lacks ' + x);
  }, defLine('dvList'));
  await check('inline client-name edit: click → <input>, Enter saves via rpc update_booking_guest_name (no direct update), row re-renders', async () => {
    S.mock.rows.X1 = { ...rows[0] };
    const cell = makeEl('td'); const span = makeEl('span'); span._closest = cell;
    run('dvGuestNameEdit')('X1', span);
    const inp = cell.children[0]; assert.ok(inp && inp.value === 'Original Name', 'input not created with current name');
    inp.value = '  Renamed Guest ';
    for (const f of inp.listeners.keydown || []) f({ key: 'Enter', preventDefault() {} });
    await sleep(30);
    const c = mock.calls.find(x => x.rpc === 'update_booking_guest_name');
    assert.ok(c && c.args.p_booking_id === 'X1' && c.args.p_name === 'Renamed Guest', 'rpc not called with trimmed name: ' + JSON.stringify(c && c.args));
    assert.equal(mock.calls.filter(x => x.table === 'bookings' && x.op === 'update').length, 0, 'still does a direct bookings.update');
    assert.ok(!S.dialogs.alerts.some(a => /permission denied|Could not/.test(a)), JSON.stringify(S.dialogs.alerts));
    assert.equal(mock.rows.X1.name, 'Renamed Guest', 'database row not updated');
    assert.equal(run('DV.rows.find(r=>r.id==="X1").name'), 'Renamed Guest', 'in-memory row not updated');
    assert.ok(getEl('dvList').innerHTML.includes('Renamed Guest'), 'table not re-rendered with new name');
  }, defLine('dvGuestNameSave'));
  await check('guest name: rpc missing → legacy direct-update fallback; rpc refusal / permission error is shown (never silent)', async () => {
    S.mock.calls.length = 0; S.dialogs.alerts.length = 0;
    mock.rpc = n => n === 'update_booking_guest_name' ? { data: null, error: { message: 'Could not find the function public.update_booking_guest_name', code: 'PGRST202' } } : { data: 'ok', error: null };
    await run('dvGuestNameSave')('X2', 'Fallback Name');
    assert.equal(mock.calls.filter(x => x.table === 'bookings' && x.op === 'update').length, 1, 'no fallback update');
    if (S.run('V2')) assert.ok(S.dialogs.alerts.some(a => /permission denied/.test(a)), 'v2 + missing rpc must tell the user');
    else assert.equal(S.dialogs.alerts.length, 0, JSON.stringify(S.dialogs.alerts));
    S.dialogs.alerts.length = 0; mock.rpc = n => ({ data: n === 'update_booking_guest_name' ? 'no_booking' : 'ok', error: null });
    await run('dvGuestNameSave')('X2', 'Other Name'); assert.ok(S.dialogs.alerts.some(a => /Could not save name: .*not found/.test(a)), JSON.stringify(S.dialogs.alerts));
  }, defLine('persistGuestName'));
  await check('inline edit: Escape cancels without saving', async () => {
    mock.calls.length = 0; const cell = makeEl('td'); const span = makeEl('span'); span._closest = cell;
    run('dvGuestNameEdit')('X2', span); const inp = cell.children[0]; inp.value = 'Should Not Save';
    for (const f of inp.listeners.keydown || []) f({ key: 'Escape', preventDefault() {} });
    await sleep(20); assert.ok(!mock.calls.some(c => c.op === 'update'), 'Escape still triggered an update');
  }, defLine('dvGuestNameEdit'));
}

/* ================================================================== AREA 6 — revenue gate + partial */
async function area6(t, S) {
  curArea = 6; S.reset();
  const { run, getEl } = S; const b0 = S.cfg.branches[0].id;
  const rows = [
    bk({ id: 'R1', loc_id: b0, start_min: 700, price: 1000, payment_method: 'card' }),                                         // paid
    bk({ id: 'R2', loc_id: b0, start_min: 760, price: 2000, payment_method: 'pending' }),                                      // pending, nothing collected
    bk({ id: 'R3', loc_id: b0, start_min: 820, price: 3500, payment_method: 'pending', notes: 'None [[PAID:2500:cash]]' })     // upgraded 2500 → 3500
  ];
  run(`DV.date=${JSON.stringify(ymd(new Date()))};DV.branch=${JSON.stringify(b0)};DV.rows=${JSON.stringify(rows)};TH.roster=[]`);
  run('dvKpi()'); run('dvList()');
  const kpi = getEl('dvKpi').innerHTML, list = getEl('dvList').innerHTML;
  const money = n => S.run(`money(${n})`);
  /* the Edit drawer's duration / therapy-time engines return { err } / { info }; record them like the old alert() calls */
  const say = r => { for (const m of [r.err, r.info]) if (m) S.dialogs.alerts.push(m); };
  const durSave = async (id, d, p) => say(await S.run('dvApplyDuration')(id, d, p));
  const rsSave = async (id, so, date, time) => say(await S.run('dvApplyReschedule')(id, so, date, S.run(`textToMins(${JSON.stringify(time)})`)));
  await check('NET REVENUE excludes pending (₹2,000) but counts collected partial ₹2,500 → ₹3,500 total', () => {
    const m0 = /<div class="dv-kpi" title="([^"]*)"><span class="dv-kpi-l">Net Revenue<\/span>\s*<span class="dv-kpi-v">([^<]*)<\/span>/.exec(kpi); assert.ok(m0, 'Net Revenue chip not found');
    const m = [m0[0], m0[2], m0[1]];
    assert.equal(m[1], money(3500), `Net Revenue shows ${m[1]}, expected ${money(3500)} (₹1,000 paid + ₹2,500 collected partial; pending ₹2,000 excluded)`);
    assert.ok(m[2].includes(money(3000)), `pending subtitle "${m[2]}" should include ${money(3000)} (₹2,000 + ₹1,000 balance)`);
    return `card: ${m[1]} · "${m[2]}"`;
  }, defLine('dvKpi'));
  await check('upgraded row shows "Paid ₹2,500" and "₹1,000 Pending" in the read-only ledger', () => {
    const r3 = (list.match(/<tr id="bk-R3"[\s\S]*?<\/tr>/) || [''])[0];
    const txt = r3.replace(/<[^>]+>/g, ' · ').replace(/(\s*·\s*)+/g, ' · ');
    assert.ok(txt.includes('Paid ' + money(2500)), `no "Paid ${money(2500)}" in row text: ${txt}`);
    assert.ok(txt.includes(money(1000) + ' Pending'), `no "${money(1000)} Pending" in row text`);
    return 'NOTE: Paid/Pending render as two stacked lines (not one literal "Paid ₹2,500 · ₹1,000 Pending" string)';
  }, defLine('dvList'));
  await check('Billing opens as an inline Room View drawer (ledger stays hidden) and pre-fills the partial banner: collected ₹2,500 / remaining ₹1,000', () => {
    getEl('dvList').classList.add('hidden');
    run('dvBillingToggle')('R3');
    const d = run('dvDrawerEl'); assert.ok(d && d.innerHTML, 'billing drawer not mounted'); assert.equal(run('dvDrawerKey'), 'R3|billing');
    assert.equal(getEl('dvList').classList.contains('hidden'), true, 'billing un-hid the ledger');
    assert.ok(d.innerHTML.includes('Previously collected') && d.innerHTML.includes(money(2500)) && d.innerHTML.includes(money(1000)), 'partial banner missing/wrong');
    assert.ok(d.innerHTML.includes(`dvBillingSave('R3', this)`) && d.innerHTML.includes('id="bl-split-R3"'), 'drawer lacks Save Billing / split payment');
    run('dvBillingToggle')('R3'); assert.equal(run('dvDrawerEl'), null, 'second click did not close the drawer');
  }, defLine('dvBillingToggle'));
  await check('Change Duration (dvApplyDuration) upgrade ₹2,500 → ₹3,500 writes [[PAID:2500:cash]] and payment_method=pending', async () => {
    S.reset(); const b = bk({ id: 'D1', loc_id: b0, start_min: 700, duration: 60, price: 2500, payment_method: 'cash' });
    run(`DV.rows=[${JSON.stringify(b)}]; dvLoad=async function(){}`);
    await durSave('D1', 60, 3500);
    const upd = upgradeWrite(S);
    assert.ok(upd, 'no bookings.update after adjust_session; alerts=' + JSON.stringify(S.dialogs.alerts));
    assert.ok(/\[\[PAID:2500:cash\]\]/.test(upd.args[0].notes), 'notes missing [[PAID:2500:cash]]: ' + upd.args[0].notes);
    assert.equal(upd.args[0].payment_method, 'pending');
  }, defLine('dvApplyDuration'));
  const upgradeCase = async (label, booking, price, expect) => {
    S.reset(); run(`DV.rows=[${JSON.stringify(booking)}]; dvLoad=async function(){}`);
    S.mock.rpc = () => ({ data: 'ok', error: null });
    S.mock.handler = (tbl, ops) => ({ data: [{ price }], error: null });
    return { booking };
  };
  await check('Change Duration (dvApplyDuration): upgrade above paid → [[PAID]] + payment_method=pending + "Updated! … Pending payment." message', async () => {
    const b = bk({ id: 'U9', loc_id: b0, start_min: 700, duration: 60, price: 2500, payment_method: 'cash' });
    await upgradeCase('dur', b, 3500); await durSave('U9', 60, 3500);
    const upd = upgradeWrite(S);
    assert.ok(upd, 'no update; alerts=' + JSON.stringify(S.dialogs.alerts));
    assert.ok(/\[\[PAID:2500:cash\]\]/.test(upd.args[0].notes) && upd.args[0].payment_method === 'pending', JSON.stringify(upd.args[0]));
    const want = `Updated! ${money(2500)} already paid — ${money(1000)} Pending payment.`;
    assert.ok(S.dialogs.alerts.includes(want), `missing message "${want}"; got ${JSON.stringify(S.dialogs.alerts)}`);
  }, defLine('dvApplyDuration'));
  await check('Change Therapy/Time (dvApplyReschedule): upgrade above paid → [[PAID]] + payment_method=pending + same message', async () => {
    const b = bk({ id: 'U8', loc_id: b0, start_min: 700, duration: 60, price: 2500, payment_method: 'cash' });
    await upgradeCase('rs', b, 3500); await rsSave('U8', 'opt-uuid', ymd(new Date()), '15:00');
    const upd = upgradeWrite(S);
    assert.ok(S.mock.calls.some(c => c.rpc === 'reschedule_booking'), 'reschedule_booking rpc not called');
    assert.ok(upd, 'no bookings.update after reschedule (upgrade not tracked); alerts=' + JSON.stringify(S.dialogs.alerts));
    assert.ok(/\[\[PAID:2500:cash\]\]/.test(upd.args[0].notes) && upd.args[0].payment_method === 'pending', JSON.stringify(upd.args[0]));
    assert.ok(S.dialogs.alerts.includes(`Updated! ${money(2500)} already paid — ${money(1000)} Pending payment.`), 'message missing: ' + JSON.stringify(S.dialogs.alerts));
  }, defLine('dvApplyReschedule'));
  await check('upgrade of a SPLIT-paid booking (₹3,000 cash + ₹2,000 upi, then ₹6,000): PAID=5000:split, old [[SP]] stripped, balance ₹1,000', async () => {
    for (const fn of ['dur', 'rs']) {
      const b = bk({ id: 'U7', loc_id: b0, start_min: 700, duration: 60, price: 5000, payment_method: 'upi', notes: 'Note [[SP:cash:3000:upi:2000]]' });
      await upgradeCase(fn, b, 6000);
      if (fn === 'dur') { await durSave('U7', 60, 6000); }
      else { await rsSave('U7', 'o', ymd(new Date()), '15:00'); }
      const upd = upgradeWrite(S); assert.ok(upd, fn + ': no update');
      const n = upd.args[0].notes; assert.ok(/\[\[PAID:5000:split\]\]/.test(n) && !/\[\[SP:/.test(n), fn + ': notes=' + n); assert.equal(upd.args[0].payment_method, 'pending');
      assert.ok(S.dialogs.alerts.some(a => a.includes(money(5000)) && a.includes(money(1000) + ' Pending')), fn + ': message');
    }
  }, defLine('applyUpgradeBalanceMeta'));
  await check('no upgrade tracking when price does not exceed paid amount, or nothing was paid yet', async () => {
    const cases = [bk({ id: 'N1', loc_id: b0, price: 2500, payment_method: 'cash' }), bk({ id: 'N2', loc_id: b0, price: 2500, payment_method: 'pending' })];
    for (const [i, b] of cases.entries()) { const r = run(`applyUpgradeBalanceMeta(${JSON.stringify(b)}, ${i === 0 ? 2000 : 3500})`); assert.equal(r.isUpgrade, false, `case ${i}`); assert.equal(r.payment_method, b.payment_method); }
  }, defLine('applyUpgradeBalanceMeta'));
  /* ---- bookings_check (end_min bounds) — see supabase/migrations/20261201000100_fix_bookings_check_midnight.sql ---- */
  const seed = b => { const r = { ...b, kind: 'booking' }; S.mock.rows[r.id] = r; return r; };
  await check('constraint mirror: pre-fix "bookings_check" rejects end 00:30 (1470); post-fix accepts; paid→pending update passes every mirrored check', () => {
    const late = bk({ id: 'M0', loc_id: b0, start_min: 1380, duration: 90, price: 2500, payment_method: 'cash' });
    assert.match(validateBooking(late, 'pre') || '', /violates check constraint "bookings_check"/);
    assert.equal(validateBooking(late, 'post'), null);
    const day = bk({ id: 'M1', loc_id: b0, start_min: 700, duration: 90, price: 3500, payment_method: 'pending', notes: 'None [[PAID:2500:cash]]' });
    assert.equal(validateBooking(day, 'pre'), null, 'the paid→pending update itself must never violate a constraint');
    assert.match(validateBooking({ ...day, payment_method: 'unpaid' }, 'post') || '', /bookings_payment_method_check/);
  }, 'scripts/verify-today.mjs validateBooking()');
  await check('migration 20261201000100 drops "bookings_check" and re-adds a bound of 1470', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261201000100_fix_bookings_check_midnight.sql'), 'utf8');
    assert.match(sql, /drop constraint if exists bookings_check;/); assert.match(sql, /end_min > start_min and end_min <= 1470/);
    assert.ok(!/drop constraint[^;]*bookings_check1/.test(sql), 'must not drop bookings_check1 (hold token rule)');
  }, 'supabase/migrations/20261201000100_fix_bookings_check_midnight.sql');
  await check('upgrade of a paid booking across midnight (23:00, 60→90 min, ends 00:30) saves via BOTH Change Duration and Change Therapy/Time when migration is applied', async () => {
    for (const fn of ['dur', 'rs']) {
      S.reset(); const b = seed(bk({ id: 'MD', loc_id: b0, start_min: 1380, duration: 60, price: 2500, payment_method: 'cash' }));
      run(`DV.rows=[${JSON.stringify(b)}]; dvLoad=async function(){}`); S.mock.constraints = 'post'; S.mock.rescheduleTo = { duration: 90, price: 3500 };
      S.mock.handler = () => ({ data: [{ price: S.mock.rows.MD.price }], error: null });
      if (fn === 'dur') { await durSave('MD', 90, 3500); }
      else { await rsSave('MD', 'o', ymd(new Date()), '23:00'); }
      assert.ok(!S.dialogs.alerts.some(a => /Could not|violates/.test(a)), fn + ': ' + JSON.stringify(S.dialogs.alerts));
      const row = S.mock.rows.MD; assert.equal(row.payment_method, 'pending', fn + ': payment_method'); assert.match(row.notes, /\[\[PAID:2500:cash\]\]/, fn + ': notes');
      assert.ok(S.dialogs.alerts.includes(`Updated! ${money(2500)} already paid — ${money(1000)} Pending payment.`), fn + ': message ' + JSON.stringify(S.dialogs.alerts));
    }
  }, defLine('dvApplyDuration'));
  await check('if the migration is NOT applied (old bookings_check ≤ 1440): clear explanation shown, no raw SQL error, no half-written payment state', async () => {
    for (const fn of ['dur', 'rs']) {
      S.reset(); const b = seed(bk({ id: 'MP', loc_id: b0, start_min: 1380, duration: 60, price: 2500, payment_method: 'cash' }));
      run(`DV.rows=[${JSON.stringify(b)}]; dvLoad=async function(){}`); S.mock.constraints = 'pre'; S.mock.rescheduleTo = { duration: 90, price: 3500 };
      if (fn === 'dur') { await durSave('MP', 90, 3500); }
      else { await rsSave('MP', 'o', ymd(new Date()), '23:00'); }
      const a = S.dialogs.alerts.join(' | ');
      assert.ok(/20261201000100_fix_bookings_check_midnight/.test(a) && /midnight/.test(a), fn + ': no explanation: ' + a);
      assert.ok(!/violates check constraint/.test(a), fn + ': raw SQL error leaked: ' + a);
      assert.equal(S.mock.rows.MP.payment_method, 'cash', fn + ': payment_method must be untouched'); assert.ok(!/PAID/.test(S.mock.rows.MP.notes || ''), fn + ': notes must be untouched');
    }
  }, defLine('bookingDbErrorText'));
  /* ---- RLS: staff cannot UPDATE bookings directly; upgrade metadata goes through mark_booking_upgrade_pending ---- */
  const isV2 = run('V2');
  await check(isV2 ? 'mock RLS mirrors live v2: direct bookings.update({notes,payment_method}) → "permission denied for table bookings"; status-only update + rpc succeed' : 'legacy backend: direct updates stay permitted in the mock (legacy RLS is not described in this repo)', async () => {
    S.reset(); const r = seed(bk({ id: 'RL', loc_id: b0, start_min: 700, price: 2500, payment_method: 'cash' }));
    const direct = await S.ctx.supabase.createClient().from('bookings').update({ notes: 'x [[PAID:100:cash]]', payment_method: 'pending' }).eq('id', 'RL');
    if (isV2) assert.equal(direct.error && direct.error.message, 'permission denied for table bookings');
    else assert.equal(direct.error, null);
    const via = await S.ctx.supabase.createClient().rpc('mark_booking_upgrade_pending', { p_booking_id: 'RL', p_notes: 'x [[PAID:100:cash]]' });
    assert.equal(via.data, 'ok');
    const status = await S.ctx.supabase.createClient().from('bookings').update({ status: 'noshow' }).eq('id', 'RL');
    if (isV2) assert.equal(status.error, null, 'status-only update is granted'); 
  }, 'supabase/migrations/20261119000800_rls_and_grants.sql:57');
  await check('Change Duration AND Change Therapy/Time persist the balance via rpc mark_booking_upgrade_pending (no direct bookings.update, no "permission denied")', async () => {
    for (const fn of ['dur', 'rs']) {
      S.reset(); const b = seed(bk({ id: 'RP', loc_id: b0, start_min: 700, duration: 60, price: 2500, payment_method: 'cash' }));
      run(`DV.rows=[${JSON.stringify(b)}]; dvLoad=async function(){}`); S.mock.rescheduleTo = { duration: 90, price: 3500 };
      S.mock.handler = () => ({ data: [{ price: S.mock.rows.RP.price }], error: null });
      if (fn === 'dur') { await durSave('RP', 90, 3500); }
      else { await rsSave('RP', 'o', ymd(new Date()), '11:40'); }
      const c = S.mock.calls.find(x => x.rpc === 'mark_booking_upgrade_pending'); assert.ok(c, fn + ': rpc not called');
      assert.equal(c.args.p_booking_id, 'RP'); assert.match(c.args.p_notes, /\[\[PAID:2500:cash\]\]/);
      assert.equal(directBookingUpdates(S).length, 0, fn + ': still does a direct bookings.update');
      assert.ok(!S.dialogs.alerts.some(a => /permission denied|could not be recorded/.test(a)), fn + ': ' + JSON.stringify(S.dialogs.alerts));
      assert.equal(S.mock.rows.RP.payment_method, 'pending'); assert.ok(S.dialogs.alerts.includes(`Updated! ${money(2500)} already paid — ${money(1000)} Pending payment.`), fn + ' message');
    }
  }, defLine('persistUpgradeBalance'));
  await check('rpc refusal codes are explained (membership-paid booking / invalid amount / not confirmed)', async () => {
    for (const [code, re] of [['membership_booking', /Billing/], ['invalid', /not valid/], ['not_confirmed', /confirmed/], ['no_booking', /not found/]]) {
      S.reset(); const b = bk({ id: 'RC', loc_id: b0, price: 2500, payment_method: 'cash' }); run(`DV.rows=[${JSON.stringify(b)}]; dvLoad=async function(){}`);
      S.mock.rpc = n => ({ data: n === 'mark_booking_upgrade_pending' ? code : 'ok', error: null });
      await durSave('RC', 90, 3500);
      assert.ok(S.dialogs.alerts.some(a => /could not be recorded/.test(a) && re.test(a)), `${code}: ` + JSON.stringify(S.dialogs.alerts));
    }
  }, defLine('persistUpgradeBalance'));
  await check('database without the rpc (legacy Thalasso DB) falls back to the old direct update', async () => {
    S.reset(); const b = bk({ id: 'FB', loc_id: b0, price: 2500, payment_method: 'cash' }); run(`DV.rows=[${JSON.stringify(b)}]; dvLoad=async function(){}`);
    S.mock.rpc = n => n === 'mark_booking_upgrade_pending' ? { data: null, error: { message: 'Could not find the function public.mark_booking_upgrade_pending(p_booking_id, p_notes) in the schema cache', code: 'PGRST202' } } : { data: 'ok', error: null };
    await durSave('FB', 90, 3500);
    const d = directBookingUpdates(S); assert.equal(d.length, 1, 'expected one fallback direct update');
    assert.ok(/\[\[PAID:2500:cash\]\]/.test(d[0].args[0].notes) && d[0].args[0].payment_method === 'pending');
    if (isV2) assert.ok(S.dialogs.alerts.some(a => /permission denied/.test(a)), 'on v2 the fallback is denied by RLS and the user must be told');
  }, defLine('persistUpgradeBalance'));
  await check('migration 20261202000100: SECURITY DEFINER, auth.uid() + staff_ok + confirmed guard, validates [[PAID]] amount, revoke anon / grant authenticated', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261202000100_mark_booking_upgrade_pending.sql'), 'utf8');
    for (const re of [/create or replace function public\.mark_booking_upgrade_pending\(\s*p_booking_id uuid,\s*p_notes\s+text\s*\)/, /security definer/, /auth\.uid\(\) is null/, /private\.staff_ok\(b\.tenant_id, b\.branch_id\)/,
      /b\.status <> 'confirmed'/, /\[\[PAID:/, /set notes = p_notes, payment_method = 'pending'/, /revoke all on function public\.mark_booking_upgrade_pending\(uuid, text\) from public, anon;/, /grant execute on function public\.mark_booking_upgrade_pending\(uuid, text\) to authenticated;/])
      assert.match(sql, re);
  }, 'supabase/migrations/20261202000100_mark_booking_upgrade_pending.sql');
}

/* ================================================================== AREA 7 — split payments + GST */
async function area7(t, S) {
  curArea = 7; S.reset();
  const { run, getEl } = S; const gstPct = run('GST_PCT'); const b0 = S.cfg.branches[0].id;
  const money = n => run(`money(${n})`);
  const lb = gstPct === 5;
  await check(`GST_PCT is ${lb ? 5 : 0} for ${t}`, () => assert.equal(gstPct, lb ? 5 : 0, `GST_PCT=${gstPct}`), 'src/js/state.js (GST_PCT)');
  const sp = bk({ price: 5000, payment_method: 'upi', notes: 'None [[SP:cash:2000:upi:3000]]' });
  await check(lb ? 'LaBella: ₹2,000 cash + ₹3,000 UPI → GST ₹150' : 'Thalasso: split ₹2,000 cash + ₹3,000 UPI → GST ₹0', () =>
    assert.equal(run(`computeGstAmt(${JSON.stringify(sp)})`), lb ? 150 : 0), defLine('computeGstAmt'));
  await check(lb ? 'LaBella: 100% cash → GST ₹0' : 'Thalasso: cash → GST ₹0', () =>
    assert.equal(run(`computeGstAmt(${JSON.stringify(bk({ price: 5000, payment_method: 'cash' }))})`), 0), defLine('computeGstAmt'));
  await check(lb ? 'LaBella: 100% card → 5% of full ₹5,000 = ₹250 (control)' : 'Thalasso: card / upi / split → GST ₹0 (any mode)', () => {
    for (const pm of ['card', 'upi', 'upi2', 'cheque'])
      assert.equal(run(`computeGstAmt(${JSON.stringify(bk({ price: 5000, payment_method: pm }))})`), lb ? 250 : 0, `mode ${pm}`);
  }, defLine('computeGstAmt'));
  await check('buildSplitPayload(cash 2000 + upi 3000 of 5000) → tag [[SP:cash:2000:upi:3000]], dominant=upi', () => {
    const r = run(`buildSplitPayload('cash',2000,'upi',3000,5000,true)`);
    assert.equal(r.err, null, r.err); assert.equal(r.noteTag, ' [[SP:cash:2000:upi:3000]]'); assert.equal(r.dominant, 'upi');
    assert.equal(run(`buildSplitPayload('cash',2000,'upi',2500,5000,true)`).err !== null, true, 'mismatched total should be rejected');
    assert.equal(run(`buildSplitPayload('upi',2000,'upi',3000,5000,true)`).err !== null, true, 'same mode twice should be rejected');
  }, defLine('buildSplitPayload'));
  await check('booking-form split UI (aGstRefresh): cash ₹2,000 + UPI remainder', () => {
    const menuSvc = run(`menuFor(${JSON.stringify(b0)})[0]`);
    S.setVals({ aPayMethod: 'cash', aSrv: `${menuSvc.id}|60|5000`, aSplitMode: 'upi', aSplitAmt1: '2000' });
    getEl('aSplitToggle').checked = true; getEl('aGstPreview').classList.add('hidden'); getEl('aGstPreview').innerText = '';
    run('aGstRefresh()');
    if (!lb) { assert.equal(getEl('aGstPreview').innerText, '', 'Thalasso must not show a GST preview'); return; }
    const txt = getEl('aGstPreview').innerText;
    assert.ok(txt.includes(money(3000)) && txt.includes(money(150)) && txt.includes(money(5150)), `preview "${txt}" should show non-cash ${money(3000)}, GST ${money(150)}, Grand Total ${money(5150)}`);
    return txt;
  }, defLine('aGstRefresh'));
  await check('booking table row + KPI show Grand Total ₹5,150 (LaBella) / ₹5,000 (Thalasso) for the split booking', () => {
    run(`DV.date=${JSON.stringify(ymd(new Date()))};DV.branch=${JSON.stringify(b0)};DV.rows=[${JSON.stringify({ ...sp, id: 'S1', loc_id: b0, start_min: 700, end_min: 760, status: 'confirmed', duration: 60 })}];TH.roster=[]`);
    run('dvList()'); run('dvKpi()');
    const want = money(lb ? 5150 : 5000);
    assert.ok(getEl('dvList').innerHTML.includes(want), `row missing grand total ${want}`);
    if (lb) assert.ok(getEl('dvKpi').innerHTML.includes(want) && getEl('dvKpi').innerHTML.includes('+' + money(150) + ' GST'), 'KPI GST card wrong');
  }, defLine('dvKpi'));
  await check('billing panel GST helper (blGstRefresh): new non-cash portion only', () => {
    if (!lb) return 'n/a for 0% GST';
    run(`DV.rows=[${JSON.stringify(bk({ id: 'B1', price: 5000, payment_method: 'pending' }))}]`);
    S.setVals({ 'bl-pm-B1': 'cash', 'bl-sa1-B1': '2000', 'bl-sm2-B1': 'upi', 'bl-addonamt-B1': '0', 'bl-discamt-B1': '0' }); getEl('bl-split-B1').checked = true;
    run('blGstRefresh')('B1'); const txt = getEl('bl-gst-B1').innerText;
    assert.ok(txt.includes(money(3000)) && txt.includes(money(150)), `"${txt}" should be GST ${money(150)} on ${money(3000)}`);
  }, defLine('blGstRefresh'));
  /* ---- dvBillingSave persists notes through rpc update_booking_notes (strict v2 RLS mock: direct updates denied) ---- */
  const bill = async (booking, vals, opts = {}) => {
    S.reset(); const b = { ...booking, kind: 'booking', status: 'confirmed', start_min: 700, duration: 60, end_min: 760 }; if (!opts.rpc) S.mock.rows[b.id] = { ...b };   // custom rpc stubs bypass the row model
    run(`DV.rows=[${JSON.stringify(b)}]; dvLoad=async function(){}`);
    S.setVals({ [`bl-pm-${b.id}`]: 'cash', [`bl-addon-${b.id}`]: '', [`bl-addonamt-${b.id}`]: '0', [`bl-disc-${b.id}`]: '', [`bl-discamt-${b.id}`]: '0', [`bl-mid-${b.id}`]: '', ...vals });
    if (opts.split) { getEl(`bl-split-${b.id}`).checked = true; }
    if (opts.rpc) S.mock.rpc = opts.rpc;
    await run('dvBillingSave')(b.id, makeEl('btn')); return S.mock.rows[b.id];
  };
  const noDirect = () => assert.equal(S.mock.calls.filter(x => x.table === 'bookings' && x.op === 'update').length, 0, 'direct bookings.update attempted');
  await check('dvBillingSave split (₹2,000 cash + ₹3,000 UPI): [[SP:..]] persisted via update_booking_notes, payment_method = dominant (upi), no errors', async () => {
    const r = await bill(bk({ id: 'BL1', loc_id: b0, price: 5000, payment_method: 'pending', notes: 'Walk-in' }), { 'bl-pm-BL1': 'cash', 'bl-sa1-BL1': '2000', 'bl-sm2-BL1': 'upi' }, { split: true });
    const c = S.mock.calls.find(x => x.rpc === 'update_booking_notes'); assert.ok(c, 'update_booking_notes not called; alerts=' + JSON.stringify(S.dialogs.alerts));
    assert.match(c.args.p_notes, /\[\[SP:cash:2000:upi:3000\]\]/); assert.ok(c.args.p_notes.startsWith('Walk-in')); noDirect();
    assert.equal(r.payment_method, 'upi'); assert.match(r.notes, /\[\[SP:cash:2000:upi:3000\]\]/, 'database notes missing split tag');
    assert.equal(S.dialogs.alerts.length, 0, JSON.stringify(S.dialogs.alerts));
  }, defLine('dvBillingSave'));
  await check('dvBillingSave completing a partial payment clears [[PAID:..]] (notes → clean text), payment_method becomes the chosen mode', async () => {
    const r = await bill(bk({ id: 'BL2', loc_id: b0, price: 3500, payment_method: 'pending', notes: 'Walk-in [[PAID:2500:cash]]' }), { 'bl-pm-BL2': 'cash' });
    const c = S.mock.calls.find(x => x.rpc === 'update_booking_notes'); assert.ok(c, 'update_booking_notes not called'); assert.equal(c.args.p_notes, 'Walk-in'); noDirect();
    assert.ok(!/PAID/.test(r.notes), 'PAID tag still in database notes: ' + r.notes); assert.equal(r.payment_method, 'cash'); assert.equal(S.dialogs.alerts.length, 0, JSON.stringify(S.dialogs.alerts));
    const r2 = await bill(bk({ id: 'BL3', loc_id: b0, price: 3500, payment_method: 'pending', notes: 'None [[PAID:2500:cash]]' }), { 'bl-pm-BL3': 'cash' });
    assert.equal(r2.notes, 'None', 'notes that become empty must be stored as "None"');
  }, defLine('dvBillingSave'));
  await check('dvBillingSave removing a split clears the old [[SP:..]] tag', async () => {
    const r = await bill(bk({ id: 'BL4', loc_id: b0, price: 5000, payment_method: 'upi', notes: 'Walk-in [[SP:cash:2000:upi:3000]]' }), { 'bl-pm-BL4': 'upi' });
    const c = S.mock.calls.find(x => x.rpc === 'update_booking_notes'); assert.ok(c); assert.ok(!/SP:/.test(c.args.p_notes)); assert.ok(!/SP:/.test(r.notes)); noDirect();
  }, defLine('dvBillingSave'));
  await check('dvBillingSave: no notes change → no notes write; a failing notes write is SHOWN (rpc error / refusal), not swallowed', async () => {
    await bill(bk({ id: 'BL5', loc_id: b0, price: 1000, payment_method: 'pending', notes: 'plain' }), { 'bl-pm-BL5': 'cash' });
    assert.ok(!S.mock.calls.some(x => x.rpc === 'update_booking_notes'), 'needless notes write');
    await bill(bk({ id: 'BL6', loc_id: b0, price: 5000, payment_method: 'pending', notes: 'x' }), { 'bl-pm-BL6': 'cash', 'bl-sa1-BL6': '2000', 'bl-sm2-BL6': 'upi' },
      { split: true, rpc: (n) => n === 'update_booking_notes' ? { data: null, error: { message: 'boom' } } : { data: 'ok', error: null } });
    assert.ok(S.dialogs.alerts.some(a => /split-payment note could not be saved: boom/.test(a)), 'error not surfaced: ' + JSON.stringify(S.dialogs.alerts));
  }, defLine('persistBookingNotes'));
  await check('dvBillingSave: rpc missing → legacy direct-update fallback; on v2 the denial is shown', async () => {
    await bill(bk({ id: 'BL7', loc_id: b0, price: 5000, payment_method: 'pending', notes: 'x' }), { 'bl-pm-BL7': 'cash', 'bl-sa1-BL7': '2000', 'bl-sm2-BL7': 'upi' },
      { split: true, rpc: n => n === 'update_booking_notes' ? { data: null, error: { message: 'Could not find the function public.update_booking_notes', code: 'PGRST202' } } : { data: 'ok', error: null } });
    assert.equal(S.mock.calls.filter(x => x.table === 'bookings' && x.op === 'update').length, 1, 'no fallback update');
    if (S.run('V2')) assert.ok(S.dialogs.alerts.some(a => /permission denied/.test(a)), 'v2 denial not shown'); else assert.equal(S.dialogs.alerts.length, 0);
  }, defLine('persistBookingNotes'));
  await check('migration 20261202000200: both functions SECURITY DEFINER + auth.uid() + staff_ok, revoke anon / grant authenticated', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261202000200_booking_name_and_notes_rpcs.sql'), 'utf8');
    for (const re of [/function public\.update_booking_guest_name\(\s*p_booking_id uuid,\s*p_name\s+text\s*\)/, /function public\.update_booking_notes\(\s*p_booking_id uuid,\s*p_notes\s+text\s*\)/,
      /security definer/, /auth\.uid\(\) is null/, /private\.staff_ok\(b\.tenant_id, b\.branch_id\)/, /v_name = ''/, /set name = v_name/, /set notes = v_notes/,
      /revoke all on function public\.update_booking_guest_name\(uuid, text\) from public, anon;/, /revoke all on function public\.update_booking_notes\(uuid, text\)\s+from public, anon;/,
      /grant execute on function public\.update_booking_guest_name\(uuid, text\) to authenticated;/, /grant execute on function public\.update_booking_notes\(uuid, text\)\s+to authenticated;/])
      assert.match(sql, re);
    assert.equal((sql.match(/security definer/g) || []).length, 2);
  }, 'supabase/migrations/20261202000200_booking_name_and_notes_rpcs.sql');
}

/* ================================================================== AREA 8 — roster */
async function area8(t, S) {
  curArea = 8; S.reset();
  const { run, getEl, mock } = S; const b0 = S.cfg.branches[0].id; const today = ymd(new Date());
  await check('thGridToggle() toggles roster visibility + button label', () => {
    const wrap = getEl('thGridWrap'), btn = getEl('thGridToggle');
    run('thGridToggle()'); assert.equal(wrap.classList.contains('hidden'), true, 'not hidden after 1st click'); assert.equal(btn.innerText, 'Show Roster');
    run('thGridToggle()'); assert.equal(wrap.classList.contains('hidden'), false, 'not visible after 2nd click'); assert.equal(btn.innerText, 'Hide Roster');
  }, defLine('thGridToggle'));
  /* Stateful model of public.therapist_days: select-by-date, select-previous (.lt), upsert. arrivalNotNull mirrors the
     pre-migration "arrival_min int NOT NULL" column (supabase/migrations/20261119000200). */
  const REQUIRED = ['therapist_id', 'loc_id', 'date', 'arrival_min', 'shift_end_min'];
  const yday = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return ymd(d); })();
  const tomorrow = (() => { const d = new Date(); d.setDate(d.getDate() + 1); return ymd(d); })();
  const model = { rows: [], arrivalNotNull: false };
  const seedPrev = () => { model.rows = [
    { id: 'p1', therapist_id: 'tm', loc_id: b0, date: yday, arrival_min: 660, therapists: { name: 'Mahi', active: true } },
    { id: 'p2', therapist_id: 'ta', loc_id: b0, date: yday, arrival_min: 690, therapists: { name: 'Anjali', active: true } },
    { id: 'p3', therapist_id: 'tx', loc_id: b0, date: yday, arrival_min: 700, therapists: { name: 'Gone', active: false } },
    { id: 'p4', therapist_id: 'told', loc_id: b0, date: '2020-01-01', arrival_min: 600, therapists: { name: 'Ancient', active: true } }]; };
  const nm = { tm: 'Mahi', ta: 'Anjali' };
  mock.handler = (table, ops) => {
    if (table !== 'therapist_days') return { data: [], error: null };
    const op = n => ops.find(o => o[0] === n); const eqv = k => (ops.find(o => o[0] === 'eq' && o[1] === k) || [])[2];
    if (op('upsert')) {
      const rows = op('upsert')[1];
      if (model.arrivalNotNull && rows.some(r => r.arrival_min === null)) return { data: null, error: { message: 'null value in column "arrival_min" of relation "therapist_days" violates not-null constraint' } };
      const added = [];
      for (const r of rows) if (!model.rows.some(x => x.therapist_id === r.therapist_id && x.date === r.date)) { const n = { id: 'ins' + model.rows.length, on_leave: false, seq: model.rows.length, ...r, therapists: { name: nm[r.therapist_id] } }; model.rows.push(n); added.push(n); }
      return { data: added, error: null };
    }
    if (op('lt')) return { data: model.rows.filter(r => r.date < op('lt')[2]).sort((a, b) => b.date.localeCompare(a.date)), error: null };
    return { data: model.rows.filter(r => r.loc_id === eqv('loc_id') && r.date === eqv('date')), error: null };
  };
  const loadFor = async date => { S.setVals({ dvDate: date, dvBranch: b0 }); run(`DV.date=${JSON.stringify(date)};DV.branch=${JSON.stringify(b0)};DV.rows=[]`); mock.calls.length = 0; await run('thLoad')(); };
  run('thLoadDir = async function(){}');
  seedPrev(); await loadFor(today);
  await check('thLoad() rolls over the most recent previous day (unique, active only) with arrival_min = null and all required columns', () => {
    const up = mock.calls.find(c => c.table === 'therapist_days' && c.op === 'upsert'); assert.ok(up, 'no therapist_days upsert — rollover did not run (roster would show 0 registered)');
    const rows = up.args[0]; assert.equal(rows.length, 2, `expected 2 (Mahi, Anjali; inactive "Gone" and older-day "Ancient" excluded), got ${rows.length}: ` + JSON.stringify(rows.map(r => r.therapist_id)));
    for (const r of rows) { const miss = REQUIRED.filter(k => !(k in r)); assert.equal(miss.length, 0, 'row missing columns: ' + miss.join(',')); assert.equal(r.arrival_min, null); assert.equal(r.shift_end_min, null); assert.equal(r.date, today); assert.equal(r.loc_id, b0); }
    assert.ok(up.args[1].onConflict === 'therapist_id,date' && up.args[1].ignoreDuplicates === true, 'upsert must be conflict-safe');
    assert.equal(run('TH.roster.length'), 2, 'roster not populated after rollover'); assert.equal(run('TH.rolloverErr'), '');
    return 'tenant_id/branch_id/seq are filled by the roster_fill trigger (staff session), so they are not sent';
  }, defLine('thLoad'));
  await check('rolled-over therapists render as GREY capsules "Name (0)" (Not Arrived / Off Duty); popover arrival input is blank; counter reads 2 of N', () => {
    const g = getEl('thGrid').innerHTML;
    assert.equal((g.match(/class="th-cap th-cap-off"/g) || []).length, 2, 'expected 2 grey capsules: ' + g.slice(0, 300));
    assert.equal((g.match(/Not Arrived \/ Off Duty/g) || []).length, 2, 'expected 2 "Not Arrived / Off Duty" tooltips');
    assert.ok(g.includes('>Mahi (0)</button>') && g.includes('>Anjali (0)</button>'), 'capsule labels must be "Name (0)"');
    const dayId = run('TH.roster[0].id'); const pop = run('thPopover')(dayId, makeEl('cap'));
    assert.ok(pop && /<input id="thPopArr" type="time" step="300" value=""/.test(pop.innerHTML), 'popover arrival input not blank');
    run('dvCloseRoomPicker()');
    assert.match(getEl('thCount').innerText, /^2 of \d+ registered/);
  }, defLine('thRenderGrid'));
  await check('rollover also runs for a FUTURE date (>= today), but never for a past date', async () => {
    seedPrev(); await loadFor(tomorrow);
    assert.ok(mock.calls.some(c => c.op === 'upsert'), 'no rollover for tomorrow'); assert.equal(run('TH.roster.length'), 2);
    seedPrev(); await loadFor(yday);
    assert.ok(!mock.calls.some(c => c.op === 'upsert'), 'a PAST date must not be auto-populated');
  }, defLine('thLoad'));
  await check('re-opening an already rolled-over day does not duplicate therapists (conflict-safe)', async () => {
    seedPrev(); await loadFor(today); await loadFor(today);
    assert.equal(run('TH.roster.length'), 2); assert.equal(mock.calls.filter(c => c.op === 'upsert').length, 0, 'second load must not insert again');
  }, defLine('thLoad'));
  await check('PRE-migration (arrival_min NOT NULL): rollover failure is shown in the roster panel, not swallowed', async () => {
    seedPrev(); model.arrivalNotNull = true; await loadFor(today); model.arrivalNotNull = false;
    const g = getEl('thGrid').innerHTML; assert.ok(/not-null/.test(g) && /20261201000100_fix_bookings_check_midnight/.test(g), 'no visible error / migration hint: ' + g.slice(0, 200));
  }, defLine('thLoad'));
  await check('migration makes therapist_days.arrival_min nullable', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261201000100_fix_bookings_check_midnight.sql'), 'utf8');
    assert.match(sql, /alter table public\.therapist_days alter column arrival_min drop not null;/);
  }, 'supabase/migrations/20261201000100_fix_bookings_check_midnight.sql');
  seedPrev(); await loadFor(today);
  await check('thUpdateArrival() writes arrival_min and status flips to Available', async () => {
    const hhmm = (() => { const m = Math.max(0, nowMin() - 5); return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60); })();
    mock.calls.length = 0; run('aFillTherapists = async function(){}');
    const id = run('TH.roster[0].id');
    await run('thUpdateArrival')(id, hhmm, makeEl('inp'));
    const upd = mock.calls.find(c => c.table === 'therapist_days' && c.op === 'update');
    const want = Number(hhmm.split(':')[0]) * 60 + Number(hhmm.split(':')[1]);
    assert.ok(upd && upd.args[0].arrival_min === want, 'update payload: ' + JSON.stringify(upd && upd.args[0]));
    const st = run(`thStatus(TH.roster.find(r=>r.id===${JSON.stringify(id)}))`); assert.equal(st.label, 'Available', `status is "${st.label}" (${st.sub})`);
    return `arrival ${hhmm} → ${st.label}`;
  }, defLine('thUpdateArrival'));
  run('clearTimeout(aTherTimer);clearTimeout(aTher2Timer)');
}

/* ================================================================== AREA 9 — auto-assign */
async function area9(t, S) {
  curArea = 9; S.reset();
  const { run, getEl, mock } = S; const b0 = S.cfg.branches[0].id; const today = ymd(new Date());
  const menuSvc = run(`menuFor(${JSON.stringify(b0)})[0]`);
  const day = (id, name, arr) => ({ therapist_id: id, arrival_min: arr, shift_end_min: null, on_leave: false, seq: 0, therapists: { name } });
  const roster = [day('mahi', 'Mahi', 660), day('anjali', 'Anjali', 660), day('priya', 'Priya', 630), day('neha', 'Neha', null)];
  const done = [ // today's sessions: Mahi 2, Anjali 1, Priya 1 (statuses vary; the mock does not filter — query args are asserted separately)
    { therapist_id: 'mahi', therapist_id_2: null }, { therapist_id: 'mahi', therapist_id_2: null },
    { therapist_id: 'anjali', therapist_id_2: null }, { therapist_id: 'priya', therapist_id_2: null }];
  let busy = [];
  mock.handler = (table, ops) => {
    if (table === 'therapist_days') return { data: roster, error: null };
    if (table === 'bookings') return ops.some(o => o[0] === 'in') ? { data: done, error: null } : { data: busy, error: null };
    return { data: [], error: null };
  };
  const setup = () => { S.setVals({ dvBranch: b0, aDate: today, aTime: '12:00', aSrv: `${menuSvc.id}|60|1000` }); };
  setup();
  const pick = async () => { setup(); getEl('aTher').value = '';   /* a real <select> resets when its options are rebuilt */
    await run('aFillTherapists')(); return { sel: getEl('aTher').value, cands: run('TH.cands'), html: getEl('aTher').innerHTML }; };
  let r1;
  await check('thCandidates counts confirmed + completed + ended sessions (query status IN list)', async () => {
    await run('thCandidates')(b0, today, 720, 60);
    const q = mock.calls; // update/insert only are recorded; inspect via a spy instead
    let seen = null; const prev = mock.handler;
    mock.handler = (table, ops) => { const i = ops.find(o => o[0] === 'in'); if (i) seen = i; return prev(table, ops); };
    await run('thCandidates')(b0, today, 720, 60); mock.handler = prev;
    assert.ok(seen, 'no .in("status", …) query found'); const list = seen[2];
    for (const s of ['confirmed', 'completed', 'ended']) assert.ok(list.includes(s), `status list ${JSON.stringify(list)} lacks "${s}"`);
  }, defLine('thCandidates'));
  await check('Neha (arrival_min = null) is excluded from auto-assign and never selected', async () => {
    r1 = await pick(); const neha = r1.cands.find(c => c.id === 'neha');
    assert.ok(neha && neha.ok === false && /not arrived/i.test(neha.why), 'Neha should be ok=false/"not arrived": ' + JSON.stringify(neha));
    assert.notEqual(r1.sel, 'neha');
  }, defLine('aFillTherapists'));
  await check('1st pick = Priya (arr 10:30, 1 done) — ahead of Anjali (11:00, 1) and Mahi (11:00, 2)', () => {
    assert.equal(r1.sel, 'priya', `picked "${r1.sel}"; cands=` + JSON.stringify(r1.cands.map(c => [c.id, c.done, c.arrival, c.ok])));
  }, defLine('aFillTherapists'));
  await check('with Priya busy → 2nd pick = Anjali (1 done) ahead of Mahi (2 done)', async () => {
    busy = [{ therapist_id: 'priya', therapist_id_2: null, start_min: 700, end_min: 800 }];
    const r = await pick(); assert.equal(r.sel, 'anjali', `picked "${r.sel}"`);
  }, defLine('aFillTherapists'));
  await check('with Priya + Anjali busy → Mahi', async () => {
    busy = [{ therapist_id: 'priya', start_min: 700, end_min: 800 }, { therapist_id: 'anjali', start_min: 700, end_min: 800 }];
    const r = await pick(); assert.equal(r.sel, 'mahi', `picked "${r.sel}"`);
  }, defLine('aFillTherapists'));
  await check('everyone busy/absent → no therapist selected', async () => {
    busy = [{ therapist_id: 'priya', start_min: 700, end_min: 800 }, { therapist_id: 'anjali', start_min: 700, end_min: 800 }, { therapist_id: 'mahi', start_min: 700, end_min: 800 }];
    const r = await pick(); assert.ok(r.sel === '' || r.sel === undefined, `picked "${r.sel}" although all are busy/not arrived`);
  }, defLine('aFillTherapists'));
}

/* ================================================================== AREA 10 — hours + buffer */
async function area10(t, S) {
  curArea = 10; S.reset();
  const { run, getEl } = S;
  const tj = JSON.parse(fs.readFileSync(path.join(ROOT, 'tenants', t, 'tenant.json'), 'utf8'));
  await check('rules.bufferMins === 0 in tenant.json and BUFFER_MINS === 0 at runtime', () => {
    assert.equal(tj.rules.bufferMins, 0, 'tenant.json rules.bufferMins=' + tj.rules.bufferMins);
    assert.equal(run('BUFFER_MINS'), 0, 'BUFFER_MINS=' + run('BUFFER_MINS'));
  }, 'src/js/state.js (BUFFER_MINS)');
  await check('mpHoursRender() renders open/close <input type="time"> + midnight checkbox + Save for every branch', () => {
    run('MP.canEdit = true'); run('mpHoursRender()'); const h = getEl('mpHoursBody').innerHTML; const miss = [];
    for (const b of S.cfg.branches) {
      if (!new RegExp(`<input type="time" id="mpHoOpen_${b.id}"`).test(h)) miss.push(b.id + ':open');
      if (!new RegExp(`<input type="time" id="mpHoClose_${b.id}"`).test(h)) miss.push(b.id + ':close');
      if (!h.includes(`id="mpHoMidnight_${b.id}"`)) miss.push(b.id + ':midnight');
      if (!h.includes(`mpSaveHours('${b.id}'`)) miss.push(b.id + ':save');
    }
    assert.equal(miss.length, 0, 'missing controls: ' + miss.join(', '));
    return `${S.cfg.branches.length} branches`;
  }, defLine('mpHoursRender'));
}

/* ================================================================== AREA 11 — Ops Command Center redesign (demo branch) */
async function area11(t, S) {
  curArea = 11; S.reset();
  const { run, getEl, mock, dialogs } = S;
  const b0 = S.cfg.branches[0].id; const k = run(`capOf(${JSON.stringify(b0)})`);
  const page = fs.readFileSync(path.join(builds[t].out, 'index.html'), 'utf8');
  const money = n => run(`money(${n})`);
  const today = ymd(new Date()); const n = nowMin();
  const src = f => fs.readFileSync(path.join(JS_DIR, f), 'utf8');
  const fnBody = (file, name) => { const s = src(file); const i = s.search(new RegExp('(async\\s+)?function\\s+' + name + '\\b')); const j = s.indexOf('\n}', i); return s.slice(i, j); };

  await check('palette: Warm Sand & Sage (#F5F3EE canvas, #FCFBF8 panels, #E2DDD5 borders, #2C2A29 text, #3B6E5C primary/ribbon)', () => {
    for (const c of ['#F5F3EE', '#FCFBF8', '#E2DDD5', '#2C2A29', '#3B6E5C']) assert.ok(page.includes(c), c + ' missing from index.html');
    assert.match(page, /\.dv-ribbon \{[^}]*background: #3B6E5C/, 'ribbon not #3B6E5C');
  });

  await check('header bar: [Day View][Admin] · Branch · Date · Refresh on the left; #dvKpi (ml-auto) is the LAST item (far right)', () => {
    const bar = (page.match(/<div class="sticky top-0 z-30 dv-bar[\s\S]*?<div id="mpView"/) || [''])[0]; assert.ok(bar, 'header bar not found');
    const pos = ['id="dvTabDay"', '>Admin<', 'id="dvBranch"', 'id="dvDate"', '>Refresh<', 'id="dvKpi"'].map(x => bar.indexOf(x));
    assert.ok(pos.every(p => p > -1), 'missing: ' + JSON.stringify(pos));
    assert.deepEqual([...pos].sort((a, b) => a - b), pos, 'wrong order: ' + JSON.stringify(pos));
    assert.match(bar, /<div id="dvKpi" class="ml-auto[^"]*"><\/div>\s*<\/div>\s*<div id="mpView"/, '#dvKpi must be the last (right-most) element of the bar');
  });

  /* payment-mode rupee totals: full, [[PAID]] partial, [[SP]] split, PAID then balance paid, pending/cancelled ignored */
  const rows = [
    bk({ id: 'M1', loc_id: b0, start_min: 600, price: 1000, payment_method: 'cash' }),                                          // cash 1000
    bk({ id: 'M2', loc_id: b0, start_min: 620, price: 2000, addon_amt: 500, discount_amt: 300, payment_method: 'upi' }),         // upi 2200
    bk({ id: 'M3', loc_id: b0, start_min: 640, price: 3500, payment_method: 'pending', notes: 'x [[PAID:2500:card]]' }),         // card 2500 (partial)
    bk({ id: 'M4', loc_id: b0, start_min: 660, price: 2000, payment_method: 'card', notes: 'y [[SP:card:1500:cash:500]]' }),     // card 1500 + cash 500
    bk({ id: 'M5', loc_id: b0, start_min: 680, price: 3000, payment_method: 'upi', notes: '[[PAID:1000:cash]]' }),               // cash 1000 + upi 2000
    bk({ id: 'M6', loc_id: b0, start_min: 700, price: 9999, payment_method: 'pending' }),                                       // nothing
    bk({ id: 'M7', loc_id: b0, start_min: 720, price: 7777, payment_method: 'cash', status: 'cancelled' })                      // nothing
  ];
  await check('paymentModeTotals(): full + [[PAID:amt:mode]] partial + [[SP:m1:a1:m2:a2]] split, pending / cancelled excluded', () => {
    const tot = JSON.parse(run(`JSON.stringify(paymentModeTotals(${JSON.stringify(rows)}))`));
    assert.deepEqual(tot, { cash: 2500, upi: 4200, card: 4000 }, JSON.stringify(tot));
    return JSON.stringify(tot);
  }, defLine('paymentModeTotals'));
  await check('KPI chips: "Payment Modes" shows rupees per mode and the per-mode sum equals Net Revenue', () => {
    run(`DV.date=${JSON.stringify(today)};DV.branch=${JSON.stringify(b0)};DV.rows=${JSON.stringify(rows)};TH.roster=[]`); run('dvKpi()');
    const kpi = getEl('dvKpi').innerHTML;
    const pm = (/<span class="dv-kpi-l">Payment Modes<\/span>\s*<span class="dv-kpi-v">([^<]*)<\/span>/.exec(kpi) || [])[1];
    const want = 'Cash ' + money(2500) + ' · UPI ' + money(4200) + ' · Card ' + money(4000);
    assert.equal(pm, want);
    const net = (/<span class="dv-kpi-l">Net Revenue<\/span>\s*<span class="dv-kpi-v">([^<]*)<\/span>/.exec(kpi) || [])[1];
    assert.equal(net, money(2500 + 4200 + 4000), 'Net Revenue ' + net + ' ≠ sum of payment modes');
    for (const l of ['Bookings', 'Net Revenue', 'Discounts', 'Payment Modes']) assert.ok(kpi.includes('>' + l + '<'), l + ' chip missing');
    return pm;
  }, defLine('dvKpi'));

  /* ---------------- capsule roster ---------------- */
  const roster = [
    { id: 'd1', therapist_id: 't1', name: 'Asha',  arrival_min: n - 120, shift_end_min: null, on_leave: false, seq: 1 },   // free, arrived 2nd
    { id: 'd2', therapist_id: 't2', name: 'Bela',  arrival_min: n - 180, shift_end_min: null, on_leave: false, seq: 2 },   // free, arrived 1st
    { id: 'd3', therapist_id: 't3', name: 'Chhavi', arrival_min: n - 200, shift_end_min: null, on_leave: false, seq: 3 },  // busy, chained → free n+60
    { id: 'd4', therapist_id: 't4', name: 'Dia',   arrival_min: n - 200, shift_end_min: null, on_leave: false, seq: 4 },   // busy (2nd therapist) → free n+20
    { id: 'd5', therapist_id: 't5', name: 'Esha',  arrival_min: null, shift_end_min: null, on_leave: false, seq: 5 },      // grey: not arrived
    { id: 'd6', therapist_id: 't6', name: 'Fiza',  arrival_min: n - 300, shift_end_min: null, on_leave: true, seq: 6 }     // grey: on leave
  ];
  const tb = [
    bk({ id: 'T1', loc_id: b0, start_min: n - 30, duration: 60, therapist_id: 't3', therapist_name: 'Chhavi', room_no: 1, payment_method: 'cash' }),
    bk({ id: 'T2', loc_id: b0, start_min: n + 30, duration: 30, therapist_id: 't3', therapist_name: 'Chhavi', room_no: 1, payment_method: 'cash' }),
    bk({ id: 'T3', loc_id: b0, start_min: n - 40, duration: 60, therapist_id: null, therapist_id_2: 't4', room_no: Math.min(2, k), payment_method: 'pending' }),
    bk({ id: 'T4', loc_id: b0, start_min: n - 200, duration: 60, therapist_id: 't1', therapist_name: 'Asha', room_no: Math.min(3, k), payment_method: 'upi' })
  ];
  const hh = m => pad2(Math.floor(m / 60) % 24) + ':' + pad2(m % 60);
  const loadRoster = () => {
    run(`DV.date=${JSON.stringify(today)};DV.branch=${JSON.stringify(b0)};DV.rows=${JSON.stringify(tb)};TH.date=DV.date;TH.loc=DV.branch;TH.roster=${JSON.stringify(roster)};TH.bookings=DV.rows.filter(b=>b.status==='confirmed'&&(b.therapist_id||b.therapist_id_2))`);
    run('thRenderGrid()'); return getEl('thGrid').innerHTML;
  };
  await check('capsules: GREEN free by arrival ASC → PINK busy by free-at ASC ("Name (X) · HH:MM") → GREY last; colours per spec', () => {
    const g = loadRoster();
    const caps = [...g.matchAll(/class="th-cap th-cap-(\w+)"[^>]*>([^<]*)<\/button>/g)].map(m => m[1] + ':' + m[2]);
    assert.deepEqual(caps, ['free:Bela (0)', 'free:Asha (1)', 'busy:Dia (1) · ' + hh(n + 20), 'busy:Chhavi (2) · ' + hh(n + 60), 'off:Fiza (0)', 'off:Esha (0)'], JSON.stringify(caps));
    for (const [c, f, b, tx] of [['free', '#DCFCE7', '#16A34A', '#14532D'], ['busy', '#FEE2E2', '#DC2626', '#7F1D1D'], ['off', '#E5E7EB', '#9CA3AF', '#374151']])
      assert.match(page, new RegExp(`\\.th-cap-${c}\\s*\\{ background: ${f}; border-color: ${b}; color: ${tx};`), c + ' capsule colours wrong');
    return caps.join(' | ');
  }, defLine('thRenderGrid'));
  await check('capsule click → inline popover (arrival time + ■ End shift); End shift = ONE click, end_shift(p_force:true), no confirm()', async () => {
    run('dvLoad = async function(){}'); mock.rpc = (nm) => nm === 'end_shift' ? { data: 'ok:' + n, error: null } : { data: 'ok', error: null };
    const pop = run('thPopover')('d1', makeEl('cap'));
    assert.ok(/position:fixed;z-index:9999/.test(pop.style.cssText), 'popover not fixed/z-9999');
    assert.ok(pop.innerHTML.includes(`thEndShift('d1')`) && pop.innerHTML.includes(`thPopSaveArrival('d1')`), 'popover lacks arrival save / end shift');
    dialogs.confirms.length = 0;
    await run('thEndShift')('d1');
    const c = mock.calls.find(x => x.rpc === 'end_shift'); assert.ok(c && c.args.p_force === true && c.args.p_day_id === 'd1', 'end_shift not forced: ' + JSON.stringify(c));
    assert.equal(dialogs.confirms.length, 0, 'confirm() was shown'); assert.equal(dialogs.alerts.length, 0, 'alert() was shown: ' + dialogs.alerts.join(' | '));
    assert.equal(pop.removed, true, 'popover not closed');
  }, defLine('thEndShift'));
  await check('popover arrival edit: therapist_days.update({arrival_min}) and the capsule turns green — no alert/confirm', async () => {
    loadRoster(); mock.calls.length = 0; dialogs.alerts.length = 0;
    run('thPopover')('d5', makeEl('cap')); getEl('thPopArr').value = hh(n - 15 - ((n - 15) % 5));
    await run('thPopSaveArrival')('d5');
    const up = mock.calls.find(c => c.table === 'therapist_days' && c.op === 'update'); assert.ok(up && up.args[0].arrival_min === n - 15 - ((n - 15) % 5), 'no arrival update: ' + JSON.stringify(up && up.args));
    assert.ok(/th-cap-free"[^>]*>Esha \(0\)/.test(getEl('thGrid').innerHTML), 'Esha not green after setting arrival');
    assert.equal(dialogs.alerts.length + dialogs.confirms.length, 0, 'dialog shown');
    for (const f of ['thEndShift', 'thReopen', 'thLeave', 'thRemove', 'thUpdateArrival']) assert.ok(!/\bconfirm\(|\balert\(/.test(fnBody('roster.js', f)), f + ' still uses confirm()/alert()');
  }, defLine('thUpdateArrival'));

  /* ---------------- Room View cards ---------------- */
  const cards = [
    bk({ id: 'G1', loc_id: b0, start_min: n - 30, duration: 60, room_no: 1, payment_method: 'card', therapist_id: 't3', therapist_name: 'Chhavi' }),   // paid, 50% elapsed
    bk({ id: 'G2', loc_id: b0, start_min: n - 15, duration: 60, room_no: Math.min(2, k), payment_method: 'pending' }),                               // pending → amber
    bk({ id: 'G3', loc_id: b0, start_min: n + 120, duration: 60, room_no: 1, payment_method: 'cash', therapist_id: 't2', therapist_name: 'Bela', therapist_id_2: 't1' }),   // future paid → pink, 2 therapists
    bk({ id: 'G4', loc_id: b0, start_min: n - 20, duration: 90, room_no: null, payment_method: 'upi' })                                              // unassigned
  ];
  const cardStyle = (g, id) => (new RegExp(`<div data-bid="${id}" data-pct="(\\d+)" style="([^"]*)"`).exec(g) || []).slice(1);
  const loadGrid = () => { run(`DV.date=${JSON.stringify(today)};DV.branch=${JSON.stringify(b0)};DV.rows=${JSON.stringify(cards)};TH.roster=${JSON.stringify(roster)};TH.bookings=DV.rows.filter(b=>b.status==='confirmed'&&(b.therapist_id||b.therapist_id_2))`); run('dvGrid()'); return getEl('dvGrid').innerHTML; };
  await check('paid active card: sharp gradient #DCFCE7 → #FEE2E2 at pct = (now − start)/duration × 100; future = pink; pending = amber #FEF3C7 + PENDING', () => {
    const g = loadGrid();
    const [p1, st1] = cardStyle(g, 'G1'); assert.equal(+p1, 50, 'G1 pct ' + p1);
    assert.ok(st1.includes('linear-gradient(to bottom,#DCFCE7 0%,#DCFCE7 50%,#FEE2E2 50%,#FEE2E2 100%)'), 'G1 gradient wrong: ' + st1);
    const [, st2] = cardStyle(g, 'G2'); assert.ok(st2.includes('background:#FEF3C7;'), 'pending card not amber: ' + st2);
    assert.ok(/data-bid="G2"[\s\S]*?>PENDING</.test(g), 'no PENDING badge on G2');
    const [p3, st3] = cardStyle(g, 'G3'); assert.equal(+p3, 0); assert.ok(st3.includes('background:#FEE2E2;'), 'future card not pink: ' + st3);
    const [p4] = cardStyle(g, 'G4'); assert.equal(+p4, Math.round(20 / 90 * 100), 'unassigned pct');
    assert.ok(/width:76px;flex-shrink:0;position:sticky;left:0;/.test(g), 'Time column is not sticky');
  }, defLine('dvGrid'));
  const cardOf = (g, id) => (g.match(new RegExp(`<div data-bid="${id}"[\\s\\S]*?(?=<div data-bid=|$)`)) || [''])[0];
  await check('card text: 13.5px "Time · Guest · 60m" (name click-to-edit) · 12.5px full therapy name · 12px "Therapist 1 & Therapist 2"', () => {
    const g = loadGrid(); const c1 = cardOf(g, 'G1'), c3 = cardOf(g, 'G3');
    const t = run(`minsToText(${n - 30})`);
    assert.ok(c1.includes(`<div class="dv-cl1">${t} · <span class="dv-clink" title="Click to edit name" onclick="event.stopPropagation();dvGuestNameEdit('G1',this)">Guest</span> · <span class="dv-cdur">60m</span></div>`), 'line 1 wrong: ' + c1.slice(0, 400));
    assert.ok(c1.includes('<div class="dv-cl2" title="Test Therapy">Test Therapy</div>'), 'line 2 (therapy) wrong');
    assert.ok(c1.includes('<div class="dv-cl3">Chhavi</div>'), 'line 3 (one therapist) wrong'); assert.ok(c3.includes('<div class="dv-cl3">Bela &amp; Asha</div>'), 'line 3 (two therapists) wrong');
    for (const [c, px, w] of [['1', '13\\.5px', 700], ['2', '12\\.5px', 500], ['3', '12px', 600]]) assert.match(page, new RegExp(`\\.dv-cl${c} \\{ font-size: ${px}; font-weight: ${w};`), 'line ' + c + ' CSS');
  }, defLine('dvGrid'));
  await check('card action row = ONLY Edit · Billing · End Therapy · No-Show (no room badge "R1", no +2nd, no ⋯ menu)', () => {
    const g = loadGrid(); const c1 = cardOf(g, 'G1');
    const acts = [...c1.matchAll(/dvCardAction\('G1','(\w+)',this\)">([^<]*)</g)].map(m => m[1] + ':' + m[2]);
    assert.deepEqual(acts, ['edit:Edit', 'billing:Billing', 'end:End Therapy', 'noshow:No-Show']);
    assert.ok(!c1.includes('dvCardMenu') && !c1.includes('⋯') && !/>R\d+</.test(c1) && !c1.includes('+2nd') && !c1.includes("'room'"), 'old controls still on the card');
    assert.equal(typeof run('globalThis.dvCardMenu'), 'undefined', 'dvCardMenu still defined');
  }, defLine('dvCardAction'));
  await check('No-Show: 1st click arms the button inline ("Confirm No-Show?"), 2nd click sets status=noshow — never window.confirm()', async () => {
    loadGrid(); run('dvLoad = async function(){}'); mock.calls.length = 0; dialogs.confirms.length = 0;
    const btn = makeEl('ns'); btn.innerHTML = 'No-Show';
    run('dvCardAction')('G2', 'noshow', btn);
    assert.equal(btn.innerHTML, 'Confirm No-Show?'); assert.ok(!mock.calls.some(c => c.op === 'update'), 'saved on the first click');
    await run('dvCardAction')('G2', 'noshow', btn);
    const u = mock.calls.find(c => c.table === 'bookings' && c.op === 'update'); assert.ok(u && u.args[0].status === 'noshow', 'status not saved: ' + JSON.stringify(u && u.args));
    assert.equal(dialogs.confirms.length, 0, 'confirm() shown'); assert.ok(!/\bconfirm\(/.test(fnBody('room-view.js', 'dvMark')), 'dvMark still calls confirm()');
  }, defLine('dvArmThen'));
  const rosterDays = () => roster.map(r => ({ therapist_id: r.therapist_id, arrival_min: r.arrival_min, shift_end_min: null, on_leave: r.on_leave, seq: r.seq, therapists: { name: r.name } }));
  await check('Edit → inline drawer under the card inside the Room View (ledger stays hidden): Therapy · Start time · Duration · Room · Therapist 1 · Therapist 2 · Save Changes · Close', async () => {
    loadGrid(); const L = getEl('dvList'); L.classList.add('hidden');
    mock.handler = tbl => tbl === 'therapist_days' ? { data: rosterDays(), error: null } : { data: [], error: null };
    await run('dvCardAction')('G1', 'edit', makeEl('e'));
    const d = run('dvDrawerEl'); assert.ok(d, 'no drawer'); assert.equal(run('dvDrawerKey'), 'G1|edit');
    assert.equal(L.classList.contains('hidden'), true, 'Edit un-hid the ledger');
    const h = d.innerHTML; const ids = ['es-srv-G1', 'es-time-G1', 'es-dur-G1', 'es-room-G1', 'es-th1-G1', 'es-th2-G1'];
    const pos = ids.map(i => h.indexOf(`id="${i}"`)); assert.ok(pos.every(p => p > -1), 'missing: ' + ids.filter((_, i) => pos[i] < 0));
    assert.deepEqual([...pos].sort((a, b) => a - b), pos, 'field order');
    for (const l of ['>Therapy<', '>Start time<', '>Duration<', '>Room<', '>Therapist 1<']) assert.ok(h.includes(l), 'label ' + l);
    assert.ok(/<option value="">Unassigned<\/option>/.test(h) && h.includes('id="es-th2-dl-G1"'), 'room Unassigned option / therapist-2 datalist');
    assert.ok(h.includes(`onclick="dvEditSave('G1',this)">Save Changes</button>`) && h.includes(`onclick="dvDrawerClose()">Close</button>`), 'Save Changes / Close');
    assert.ok(/value="t3" selected/.test(h), 'current therapist 1 not pre-selected (its own booking must not make it busy)');
    await run('dvCardAction')('G1', 'edit', makeEl('e')); assert.equal(run('dvDrawerEl'), null, 'Edit again should close the drawer');
  }, defLine('dvEditOpen'));
  await check('Save Changes: start time + room + Therapist 1 → reschedule_booking, assign_room, assign_therapist in order; drawer closes; no confirm/alert', async () => {
    loadGrid(); run('dvLoad = async function(){}'); mock.handler = tbl => tbl === 'therapist_days' ? { data: rosterDays(), error: null } : { data: [], error: null };
    await run('dvEditOpen')('G1'); mock.calls.length = 0; dialogs.alerts.length = 0; dialogs.confirms.length = 0;
    const st = cards[0].start_min + 15;
    S.setVals({ 'es-srv-G1': 's', 'es-dur-G1': '60|1000|opt-uuid-1', 'es-time-G1': hh(st), 'es-room-G1': '', 'es-th1-G1': 't2', 'es-th2-G1': '' });
    await run('dvEditSave')('G1', makeEl('save'));
    const rp = mock.calls.filter(c => c.rpc).map(c => c.rpc);
    assert.deepEqual(rp, ['reschedule_booking', 'assign_room', 'assign_therapist'], 'rpc order: ' + rp.join(' > ') + ' msg=' + getEl('es-msg-G1').innerText);
    const [r1, r2, r3] = mock.calls.filter(c => c.rpc).map(c => c.args);
    assert.ok(r1.p_service_option_id === 'opt-uuid-1' && r1.p_start_min === st, JSON.stringify(r1));
    assert.equal(r2.p_room, null); assert.ok(r3.p_slot === 'primary' && r3.p_therapist_id === 't2', JSON.stringify(r3));
    assert.equal(run('dvDrawerEl'), null, 'drawer still open'); assert.equal(dialogs.alerts.length + dialogs.confirms.length, 0, 'dialog shown');
  }, defLine('dvEditSave'));
  await check('Save Changes: duration only → adjust_session (no reschedule); end time preview uses 0-min buffer', async () => {
    loadGrid(); run('dvLoad = async function(){}'); mock.handler = tbl => tbl === 'therapist_days' ? { data: rosterDays(), error: null } : { data: [], error: null };
    await run('dvEditOpen')('G1'); mock.calls.length = 0;
    S.setVals({ 'es-srv-G1': 's', 'es-dur-G1': '90|1500|', 'es-time-G1': hh(cards[0].start_min), 'es-room-G1': '1', 'es-th1-G1': 't3', 'es-th2-G1': '' });
    run('dvEditPreview')('G1'); assert.equal(getEl('es-end-G1').innerText, 'Ends ' + run(`minsToText(${cards[0].start_min + 90})`) + ' (0-min buffer)');
    await run('dvEditSave')('G1', makeEl('save'));
    const rp = mock.calls.filter(c => c.rpc).map(c => c.rpc);
    assert.equal(rp[0], 'adjust_session', rp.join(' > ')); assert.ok(!rp.includes('reschedule_booking') && !rp.includes('assign_room') && !rp.includes('assign_therapist'), rp.join(' > '));
    const a = mock.calls.find(c => c.rpc === 'adjust_session').args; assert.ok(a.p_duration === 90 && a.p_price === 1500, JSON.stringify(a));
  }, defLine('dvEditSave'));
  await check('■ End: NO confirm(); card turns full sage at once, room + therapist released (0 buffer) before end_therapy resolves', async () => {
    loadGrid(); mock.calls.length = 0; dialogs.confirms.length = 0;
    run('dvLoad = async function(){}');
    let release; mock.rpc = (nm) => nm === 'end_therapy' ? new Promise(r => { release = () => r({ data: 'ok', error: null }); }) : { data: 'ok', error: null };
    const p = run('dvEndTherapy')('G1');
    const g = getEl('dvGrid').innerHTML; const [pct, st] = cardStyle(g, 'G1');
    assert.equal(dialogs.confirms.length, 0, 'confirm() shown');
    assert.ok(+pct === 100 && st.includes('background:#DCFCE7;'), 'card not full sage immediately: ' + pct + ' ' + st);
    assert.ok(mock.calls.some(c => c.rpc === 'end_therapy' && c.args.p_booking_id === 'G1'), 'end_therapy rpc not called');
    assert.ok(!/th-cap-busy"[^>]*>Chhavi/.test(getEl('thGrid').innerHTML), 'therapist still busy after End');
    assert.ok(/th-cap-free"[^>]*>Chhavi/.test(getEl('thGrid').innerHTML), 'therapist not green after End');
    /* the room is free again for a new walk-in starting now */
    run(`DV.rows.push(${JSON.stringify(bk({ id: 'W1', loc_id: b0, start_min: n, duration: 30, room_no: null }))})`);
    const pk = run('dvOpenRoomPicker')('W1', makeEl('a')); assert.ok(pk.innerHTML.includes(`dvAssignRoomFromGrid('W1',1,`), 'room 1 not released: ' + pk.innerHTML.slice(0, 300));
    run('dvCloseRoomPicker()'); release(); await p;
    assert.ok(!/\bconfirm\(/.test(fnBody('room-view.js', 'dvEndTherapy')), 'dvEndTherapy still calls confirm()');
  }, defLine('dvEndTherapy'));

  /* ---------------- booking ribbon + table toggle ---------------- */
  await check('BOOKING RIBBON: docked #dvAdd keeps every field in order; ribbon toggles collapse / expand', () => {
    const dock = (page.match(/<div id="dvAddDock"[\s\S]*?id="dvRibbon"[^>]*>[^<]*/) || [''])[0]; assert.ok(dock, '#dvAddDock not found');
    assert.ok(dock.includes('BOOKING RIBBON'), 'ribbon label missing');
    const ids = ['aBranchLabel', 'aSource', 'aName', 'aPhone', 'aClientCode', 'aSrv', 'aTime', 'aEnds', 'aTher', 'aTher2', 'aTherapistRequested', 'aPayMethod', 'aSplitToggle', 'aSplitAmt1', 'aSplitMode', 'aGstPreview', 'aAddon', 'aAddonAmt', 'aDiscText', 'aDiscAmt', 'aNotes', 'aAdditionalNotes', 'aMembershipCode', 'aClientCard'];
    const pos = ids.map(i => dock.indexOf(`id="${i}"`));
    assert.ok(pos.every(p => p > -1), 'missing: ' + ids.filter((_, i) => pos[i] < 0).join(','));
    assert.deepEqual([...pos].sort((a, b) => a - b), pos, 'field order changed');
    assert.ok(dock.indexOf('dvAddBooking(this)') > pos[pos.length - 1], '+ Add Booking must be last');
    assert.ok(/<option value="phone">Phone booking<\/option>\s*<option value="walkin">Walk-in<\/option>/.test(dock), 'Booking Type options');
    const add = getEl('dvAdd'); add.classList.add('hidden');
    run('dvShowAdd()'); assert.equal(add.classList.contains('hidden'), false, 'not expanded'); assert.equal(getEl('dvRibbonArrow').innerText, '◀');
    run('dvShowAdd()'); assert.equal(add.classList.contains('hidden'), true, 'not collapsed'); assert.equal(getEl('dvRibbonArrow').innerText, '▶');
  }, defLine('dvShowAdd'));
  await check('Table View: #dvList collapsed by default behind "Show Table View"; dvTableShow toggles; ledger is read-only; card actions never open it', () => {
    assert.match(page, /<div id="dvList" class="hidden[^"]*">/, '#dvList not hidden by default');
    assert.match(page, /<button id="dvTableToggle" onclick="dvTableShow\(\)"[^>]*>Show Table View<\/button>/);
    const L = getEl('dvList'), B = getEl('dvTableToggle'); L.classList.add('hidden');
    run('dvTableShow()'); assert.equal(L.classList.contains('hidden'), false); assert.equal(B.innerText, 'Hide Table View');
    run('dvTableShow()'); assert.equal(L.classList.contains('hidden'), true); assert.equal(B.innerText, 'Show Table View');
    run(`DV.rows=${JSON.stringify(cards)}`); run('dvList()');
    assert.ok(!/<input|<select|<textarea|<button/.test(getEl('dvList').innerHTML), 'ledger has edit controls');
    for (const f of ['dvCardAction', 'dvEditOpen', 'dvBillingToggle', 'dvJumpToBooking']) assert.ok(!/dvTableShow\(/.test(fnBody(f === 'dvBillingToggle' ? 'billing.js' : 'room-view.js', f)), f + ' still opens the table');
  }, defLine('dvTableShow'));
}

/* ================================================================== AREA 12 — Admin rename, membership revenue + importer, group booking */
/* minimal ZIP writer (stored or deflate) for the zero-dependency .xlsx reader test */
function makeZip(files, deflate) {
  const locals = [], cents = []; let off = 0, n = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8'), data = deflate ? zlib.deflateRawSync(raw) : raw, nm = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(deflate ? 8 : 0, 8);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(deflate ? 8 : 0, 10);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nm, data); cents.push(ch, nm); off += 30 + nm.length + data.length; n++;
  }
  const cd = Buffer.concat(cents), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(n, 8); e.writeUInt16LE(n, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  const b = Buffer.concat([...locals, cd, e]); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
}
async function area12(t, S) {
  curArea = 12; S.reset();
  const { run, getEl, mock, dialogs } = S;
  const v2 = S.cfg.backend === 'v2';
  const b0 = S.cfg.branches[0].id; const k = run(`capOf(${JSON.stringify(b0)})`);
  const page = fs.readFileSync(path.join(builds[t].out, 'index.html'), 'utf8');
  const money = n => run(`money(${n})`);
  const today = ymd(new Date());
  const branchUuid = v2 ? UUID2 : b0;
  const withBranches = (extra) => (table, ops) => table === 'branches' ? { data: [{ id: UUID2 }], error: null } : (extra ? extra(table, ops) : { data: [], error: null });

  /* ---------- STEP 1: Admin tab rename ---------- */
  await check('top-left tab reads "Admin" (was "Menu"): id dvTabPrices + onclick dvTab(\'prices\') kept', () => {
    assert.match(page, /<button id="dvTabPrices"[^>]*onclick="dvTab\('prices'\)"[^>]*>Admin<\/button>/, 'Admin tab button not found');
    assert.ok(!/id="dvTabPrices"[^>]*>Menu</.test(page), 'tab still labelled Menu');
  });

  /* ---------- STEP 2: revenue rules ---------- */
  const kpiRows = [
    bk({ id: 'K1', loc_id: b0, start_min: 600, price: 1000, payment_method: 'cash' }),
    bk({ id: 'K2', loc_id: b0, start_min: 610, price: 1500, payment_method: 'membership' }),                                         // redemption → ₹0
    bk({ id: 'K3', loc_id: b0, start_min: 620, price: 1000, payment_method: 'membership', notes: 'x [[SP:membership:800:cash:200]]' }), // only cash 200
    bk({ id: 'K4', loc_id: b0, start_min: 630, price: 2000, payment_method: 'upi', notes: 'Group[[GRP:G1:PRIMARY]]' }),
    bk({ id: 'K5', loc_id: b0, start_min: 630, price: 1500, payment_method: 'upi', notes: 'Group[[GRP:G1:CHILD]]' })
  ];
  await check('membership REDEMPTIONS excluded from Net Revenue + Payment Modes; only the out-of-pocket split portion counts', () => {
    const tot = JSON.parse(JSON.stringify(run('paymentModeTotals')(kpiRows)));
    assert.deepEqual(tot, { cash: 1200, upi: 3500 }, JSON.stringify(tot));
  }, defLine('paymentModeTotals'));
  await check('membership SALES (New/Renewed, Amount > 0) add to Net Revenue + Payment Modes on the purchase date; header chips agree', () => {
    run(`DV.rows=${JSON.stringify(kpiRows)}; DV.date=${JSON.stringify(today)}; DV.branch=${JSON.stringify(b0)}; DV.mbrSales=[{amount:25000,payment_mode:'card'},{amount:5000,payment_mode:'cash'},{amount:0,payment_mode:'legacy'}]`);
    run('dvKpi()'); const h = getEl('dvKpi').innerHTML;
    assert.ok(h.includes('Net Revenue</span> <span class="dv-kpi-v">' + money(1200 + 3500 + 30000) + '<'), 'Net Revenue wrong: ' + h.slice(0, 400));
    assert.ok(h.includes(run('esc')('Cash ' + money(6200) + ' · UPI ' + money(3500) + ' · Card ' + money(25000))), 'Payment Modes wrong: ' + h);
    assert.ok(!/Membership ₹/.test(h), 'redemptions shown as a payment mode');
    assert.ok(h.includes('Memberships</span> <span class="dv-kpi-v">' + money(30000)), 'Memberships sales chip missing');
    run('DV.mbrSales=[]');
  }, defLine('dvKpi'));
  await check('dvLoad() loads membership_sales (sale_date = day, branch_id = branch) BEFORE "await thLoad();" — v2 only', async () => {
    const src = fs.readFileSync(path.join(JS_DIR, 'room-view.js'), 'utf8'); const body = src.slice(src.indexOf('async function dvLoad()'), src.indexOf('function dvKpi()'));
    assert.ok(body.indexOf('await dvLoadMbrSales();') > -1 && body.indexOf('await dvLoadMbrSales();') < body.indexOf('await thLoad();'), 'order');
    const seen = []; mock.handler = withBranches((table, ops) => { seen.push([table, ops]); return { data: table === 'membership_sales' ? [{ amount: 700, payment_mode: 'upi' }] : [], error: null }; });
    run(`DV.date=${JSON.stringify(today)}; DV.branch=${JSON.stringify(b0)}`); await run('dvLoadMbrSales')();
    const q = seen.find(s => s[0] === 'membership_sales');
    if (!v2) { assert.equal(q, undefined, 'legacy must not query membership_sales'); assert.equal(run('DV.mbrSales.length'), 0); return 'legacy: none'; }
    assert.ok(q, 'membership_sales not queried');
    assert.ok(q[1].some(o => o[0] === 'eq' && o[1] === 'sale_date' && o[2] === today) && q[1].some(o => o[0] === 'eq' && o[1] === 'branch_id' && o[2] === UUID2), JSON.stringify(q[1]));
    assert.equal(run('DV.mbrSales[0].amount'), 700);
  }, defLine('dvLoadMbrSales'));

  /* ---------- STEP 2: Admin → Memberships form ---------- */
  await check('Admin → Memberships form has Branch, Type New/Renewed, Payment Mode Cash/UPI/Card, Amount, Sessions, Remaining, Purchase + Expiry, M-No, Name, Contact', () => {
    const card = (page.match(/<div id="mbrAdminCard"[\s\S]*?id="mbrImportBox"/) || [''])[0]; assert.ok(card, '#mbrAdminCard missing');
    for (const id of ['mbrBranch', 'mbrType', 'mbrPayMode', 'mbrAmt', 'mbrSessions', 'mbrRemaining', 'mbrPurchase', 'mbrExpires', 'mbrCode', 'mbrHolder', 'mbrPhone']) assert.ok(card.includes(`id="${id}"`), id);
    assert.match(card, /<option value="new">New<\/option><option value="renewed">Renewed<\/option>/);
    assert.match(card, /id="mbrPayMode"[\s\S]*?<option value="cash">Cash<\/option>\s*<option value="upi">UPI<\/option>\s*<option value="card">Card<\/option>/);
    const mv = (page.match(/<div id="mpView"[\s\S]*?<div id="dayView"/) || [page])[0]; assert.ok(mv.includes('id="mbrAdminCard"'), 'form must live in the Admin view');
  });
  await check('mbrInitForm fills both branch pickers from the tenant branches and defaults Purchase Date to today', () => {
    S.reset(); run('mbrInitForm()');
    for (const id of ['mbrBranch', 'mbrImpBranch']) for (const b of S.cfg.branches) assert.ok(getEl(id).innerHTML.includes(`value="${b.id}"`), id + ' lacks ' + b.id);
    assert.equal(getEl('mbrPurchase').value, today);
  }, defLine('mbrInitForm'));
  const form = (o = {}) => { S.setVals({ mbrBranch: b0, mbrType: 'renewed', mbrKind: 'membership', mbrCode: 'm-7', mbrHolder: 'Asha Verma', mbrPhone: '9876543210', mbrAmt: '12000',
    mbrPayMode: 'upi', mbrSessions: '10', mbrRemaining: '8', mbrPurchase: today, mbrExpires: '', mbrNotes: '', ...o }); };
  await check('mbrSave → rpc save_membership_purchase locked to the branch (uuid), Renewed + UPI ₹12,000 → "counted in today\'s revenue"', async () => {
    S.reset(); mock.handler = withBranches(); run('dvLoad=async function(){globalThis.__dvl=(globalThis.__dvl||0)+1}; DV.date=' + JSON.stringify(today));
    mock.rpc = n => n === 'save_membership_purchase' ? { data: { status: 'ok', code: 'M-7' }, error: null } : { data: 'ok', error: null };
    form(); await run('mbrSave')(makeEl('btn'));
    const c = mock.calls.find(x => x.rpc === 'save_membership_purchase'); assert.ok(c, 'rpc not called: ' + getEl('mbrFormMsg').innerText);
    const a = c.args;
    assert.deepEqual([a.p_branch_id, a.p_code, a.p_purchase_type, a.p_amount_paid, a.p_payment_mode, a.p_total_sessions, a.p_remaining_sessions, a.p_purchase_date, a.p_holder_name, a.p_phone],
      [branchUuid, 'M-7', 'renewed', 12000, 'upi', 10, 8, today, 'Asha Verma', '9876543210']);
    assert.match(getEl('mbrFormMsg').innerText, /counted in today's revenue/); assert.equal(run('globalThis.__dvl'), 1, 'header not refreshed');
  }, defLine('mbrSave'));
  await check('mbrSave: Amount 0 → payment mode "legacy" (no revenue); remaining > total refused; M-No clash explains "Renewed"; missing rpc → run migration', async () => {
    S.reset(); mock.handler = withBranches(); run('dvLoad=async function(){}');
    mock.rpc = () => ({ data: { status: 'ok', code: 'M-8' }, error: null });
    form({ mbrAmt: '0', mbrType: 'new' }); await run('mbrSave')(makeEl('btn'));
    let c = mock.calls.find(x => x.rpc === 'save_membership_purchase'); assert.equal(c.args.p_payment_mode, 'legacy'); assert.equal(c.args.p_amount_paid, 0);
    assert.match(getEl('mbrFormMsg').innerText, /no revenue/);
    mock.calls.length = 0; form({ mbrRemaining: '11' }); await run('mbrSave')(makeEl('btn'));
    assert.equal(mock.calls.filter(x => x.rpc).length, 0, 'invalid form reached the database'); assert.match(getEl('mbrFormMsg').innerText, /between 0 and 10/);
    mock.rpc = () => ({ data: { status: 'code_exists', code: 'M-7' }, error: null }); form({ mbrType: 'new' }); await run('mbrSave')(makeEl('btn'));
    assert.match(getEl('mbrFormMsg').innerText, /already exists[\s\S]*Renewed/);
    mock.rpc = () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.save_membership_purchase' } }); form(); await run('mbrSave')(makeEl('btn'));
    assert.match(getEl('mbrFormMsg').innerText, /20261205000100_membership_sales_and_import\.sql/);
  }, defLine('mbrSave'));

  /* ---------- STEP 2: branch-locked Excel / CSV importer ---------- */
  await check('importer UI: required Branch dropdown, Download Sample Template, file picker .xlsx/.xls/.csv, hidden "Confirm & Import" button', () => {
    const box = (page.match(/<div id="mbrImportBox"[\s\S]*?mbrImportConfirm\(this\)[^>]*>[^<]*<\/button>/) || [''])[0]; assert.ok(box, '#mbrImportBox missing');
    assert.ok(box.includes('id="mbrImpBranch"') && box.includes('mbrTemplateCsv()') && /id="mbrImpFile"[^>]*accept="\.xlsx,\.xls,\.csv"/.test(box) && box.includes('id="mbrImpPreview"'), 'controls');
    assert.match(box, /id="mbrImpBtn"[^>]*>Confirm &amp; Import 0 Members<\/button>/);
  });
  await check('Download Sample Template (.csv) has exactly the 9 columns: Name, Contact, M-No, Amount, Sessions, SessionsRemaining, Purchase Date, ExpiryDate, New or Renewed', () => {
    S.reset(); const body = run('mbrTemplateCsv()');
    assert.equal(body.split('\n')[0], 'Name,Contact,M-No,Amount,Sessions,SessionsRemaining,Purchase Date,ExpiryDate,New or Renewed');
    const a = S.dom.created.find(e => e.tagName === 'A'); assert.ok(a && a.download === 'membership_import_template.csv', 'download link');
    const back = JSON.parse(JSON.stringify(run('mbrRowsFromTable')(run('mbrParseCsv')(body))));
    assert.equal(back.missing.length, 0); assert.equal(back.rows.filter(r => !r.errs.length).length, 2, 'template rows should import cleanly');
  }, defLine('mbrTemplateCsv'));
  const csv = 'name,CONTACT,M-No,Amount,Sessions,SessionsRemaining,Purchase Date,ExpiryDate,New or Renewed\r\n' +
    '"Verma, Asha",9876543210,M-1,,10,6,15/06/2026,2027-06-14,New\r\n' +
    `Rohan,9811122233,m2,"25,000",12,12,${today},,Renewed\r\n` +
    'Dup Guest,NA,M-1,0,5,5,2026-01-01,,new\r\n' +
    ',9800000000,M-9,0,5,5,,,\r\n' +
    'Bad Row,9800000001,M-10,100,3,9,2026-13-45,,maybe\r\n';
  await check('CSV: 9 columns mapped case-insensitively; quoted commas; Amount blank → 0; today\'s Amount > 0 flagged; duplicate M-No + missing fields + bad values rejected', () => {
    S.reset(); const p = JSON.parse(JSON.stringify(run('mbrRowsFromTable')(run('mbrParseCsv')(csv)))); const r = p.rows;
    assert.equal(p.missing.length, 0); assert.equal(r.length, 5);
    assert.deepEqual([r[0].name, r[0].code, r[0].amount, r[0].sessions, r[0].remaining, r[0].purchase, r[0].expiry, r[0].type, r[0].errs.length], ['Verma, Asha', 'M-1', 0, 10, 6, '2026-06-15', '2027-06-14', 'new', 0]);
    assert.deepEqual([r[1].code, r[1].amount, r[1].type, r[1].errs.length], ['M-2', 25000, 'renewed', 0]); assert.ok(r[1].warns.some(w => /today/.test(w)), 'today revenue warn');
    assert.ok(r[2].errs.some(e => /duplicate M-No/.test(e)), 'dup not flagged: ' + JSON.stringify(r[2].errs)); assert.equal(r[2].contact, 'NA');
    assert.ok(r[3].errs.some(e => /name missing/.test(e)), 'missing name');
    assert.ok(['SessionsRemaining', 'Purchase Date', 'New or Renewed'].every(x => r[4].errs.some(e => e.includes(x))), JSON.stringify(r[4].errs));
    const miss = JSON.parse(JSON.stringify(run('mbrRowsFromTable')([['Guest', 'Phone'], ['A', '1']]))); assert.deepEqual(miss.missing, ['name', 'code', 'sessions']);
  }, defLine('mbrRowsFromTable'));
  const sheetXml = (rows) => '<worksheet><sheetData>' + rows.map((r, i) => `<row r="${i + 1}">` + r.map((c, j) => {
    const ref = String.fromCharCode(65 + j) + (i + 1);
    if (c === null) return '';
    if (typeof c === 'number') return `<c r="${ref}"><v>${c}</v></c>`;
    if (c.inline) return `<c r="${ref}" t="inlineStr"><is><t>${c.inline}</t></is></c>`;
    return `<c r="${ref}" t="s"><v>${c.s}</v></c>`; }).join('') + '</row>').join('') + '</sheetData></worksheet>';
  const strs = ['NAME', 'contact', 'm-no', 'AMOUNT', 'sessions', 'Sessions Remaining', 'purchase date', 'Expiry Date', 'New or Renewed', 'Rao &amp; Co', 'M-11', 'Renewed', 'M-12', 'New'];
  const serial = d => Math.round((Date.UTC(...d) - Date.UTC(1899, 11, 30)) / 864e5);
  const xlsxFiles = {
    'xl/workbook.xml': '<workbook xmlns:r="r"><sheets><sheet name="Members" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst>' + strs.map(s => `<si><t>${s}</t></si>`).join('') + '</sst>',
    'xl/worksheets/sheet1.xml': sheetXml([strs.slice(0, 9).map((_, i) => ({ s: i })),
      [{ s: 9 }, 9876543210, { s: 10 }, 4500, 6, 6, serial([2026, 5, 15]), serial([2027, 5, 14]), { s: 11 }],
      [{ inline: 'Meera' }, { inline: 'NA' }, { s: 12 }, 0, 4, 1, null, null, { s: 13 }]])
  };
  const xlsxCheck = rows => {
    assert.equal(rows.missing.length, 0, 'headers'); const r = rows.rows; assert.equal(r.length, 2);
    assert.deepEqual([r[0].name, r[0].contact, r[0].code, r[0].amount, r[0].sessions, r[0].remaining, r[0].purchase, r[0].expiry, r[0].type],
      ['Rao & Co', '9876543210', 'M-11', 4500, 6, 6, '2026-06-15', '2027-06-14', 'renewed']);
    assert.deepEqual([r[1].name, r[1].contact, r[1].code, r[1].amount, r[1].remaining, r[1].purchase, r[1].errs.length], ['Meera', 'NA', 'M-12', 0, 1, today, 0]);
  };
  await check('.xlsx (zero-dependency ZIP + XML reader, stored entries): shared + inline strings, numbers, Excel serial dates → same 9-column rows', async () => {
    S.reset(); S.ctx.TextDecoder = TextDecoder;
    const table = await run('mbrParseXlsx')(makeZip(xlsxFiles, false));
    xlsxCheck(JSON.parse(JSON.stringify(run('mbrRowsFromTable')(table))));
  }, defLine('mbrParseXlsx'));
  await check('.xlsx with deflate-compressed entries (DecompressionStream "deflate-raw")', async () => {
    if (typeof DecompressionStream === 'undefined' || typeof Response === 'undefined') return 'skipped: this runtime has no DecompressionStream';
    S.reset(); const saved = { Blob: S.ctx.Blob, Response: S.ctx.Response, DecompressionStream: S.ctx.DecompressionStream };
    Object.assign(S.ctx, { TextDecoder, Blob, Response, DecompressionStream });
    try { xlsxCheck(JSON.parse(JSON.stringify(run('mbrRowsFromTable')(await run('mbrParseXlsx')(makeZip(xlsxFiles, true)))))); }
    finally { Object.assign(S.ctx, saved); }
  }, defLine('mbrInflate'));
  await check('file picker: .csv → live preview; .xls → "Save As .xlsx or CSV" message; other types refused', async () => {
    S.reset(); const file = (name, text) => ({ files: [{ name, text: async () => text, arrayBuffer: async () => new ArrayBuffer(0) }] });
    await run('mbrImpFileChosen')(file('members.CSV'.toLowerCase(), csv)); assert.equal(run('MBR_IMP.rows.length'), 5);
    await run('mbrImpFileChosen')(file('old.xls', '')); assert.match(getEl('mbrImpMsg').innerText, /Save As" \.xlsx or CSV/); assert.equal(run('MBR_IMP.rows.length'), 0);
    await run('mbrImpFileChosen')(file('x.pdf', '')); assert.match(getEl('mbrImpMsg').innerText, /\.xlsx or \.csv/);
  }, defLine('mbrImpFileChosen'));
  await check('preview: OK / error / warning badges per row; "Confirm & Import 2 Members" disabled until a branch is chosen', () => {
    S.reset(); run(`MBR_IMP={rows:mbrRowsFromTable(mbrParseCsv(${JSON.stringify(csv)})).rows,file:'m.csv',missing:[]}`);
    getEl('mbrImpBranch').value = ''; run('mbrPreviewRender()');
    const h = getEl('mbrImpPreview').innerHTML, btn = getEl('mbrImpBtn');
    assert.equal((h.match(/mbr-badge mbr-ok/g) || []).length, 2); assert.equal((h.match(/mbr-badge mbr-bad/g) || []).length, 3); assert.ok(h.includes('mbr-warn'));
    assert.equal(btn.innerText, 'Confirm & Import 2 Members'); assert.equal(btn.disabled, true, 'enabled without a branch'); assert.equal(btn.classList.contains('hidden'), false);
    getEl('mbrImpBranch').value = b0; run('mbrPreviewRender()'); assert.equal(btn.disabled, false);
  }, defLine('mbrPreviewRender'));
  await check('Confirm & Import → rpc import_memberships(branch uuid, only the valid rows; Amount 0 → "legacy", Amount > 0 → chosen mode)', async () => {
    S.reset(); mock.handler = withBranches(); run('dvLoad=async function(){}');
    run(`MBR_IMP={rows:mbrRowsFromTable(mbrParseCsv(${JSON.stringify(csv)})).rows,file:'m.csv',missing:[]}`);
    S.setVals({ mbrImpBranch: b0, mbrImpMode: 'card' });
    mock.rpc = n => n === 'import_memberships' ? { data: { status: 'ok', inserted: 1, updated: 1, sales: 1, errors: [] }, error: null } : { data: 'ok', error: null };
    await run('mbrImportConfirm')(makeEl('btn'));
    const c = mock.calls.find(x => x.rpc === 'import_memberships'); assert.ok(c, 'rpc not called: ' + getEl('mbrImpMsg').innerText);
    assert.equal(c.args.p_branch_id, branchUuid); assert.equal(c.args.p_rows.length, 2);
    const [m1, m2] = c.args.p_rows;
    assert.deepEqual([m1.code, m1.amount, m1.payment_mode, m1.purchase_type, m1.remaining_sessions, m1.purchase_date], ['M-1', 0, 'legacy', 'new', 6, '2026-06-15']);
    assert.deepEqual([m2.code, m2.amount, m2.payment_mode, m2.purchase_type, m2.purchase_date], ['M-2', 25000, 'card', 'renewed', today]);
    assert.match(getEl('mbrImpMsg').innerText, /1 new, 1 updated, 1 sale/); assert.equal(run('MBR_IMP.rows.length'), 0, 'preview not cleared');
    S.reset(); getEl('mbrImpBranch').value = ''; run(`MBR_IMP={rows:mbrRowsFromTable(mbrParseCsv(${JSON.stringify(csv)})).rows,file:'m.csv',missing:[]}`);
    await run('mbrImportConfirm')(makeEl('btn')); assert.equal(mock.calls.filter(x => x.rpc).length, 0, 'imported without a branch');
  }, defLine('mbrImportConfirm'));
  await check('migration 20261205000100: purchase_date/type, membership_sales, save_membership_purchase + import_memberships (branch-locked upsert by code)', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261205000100_membership_sales_and_import.sql'), 'utf8');
    for (const s of ['create table if not exists public.membership_sales', 'function public.save_membership_purchase', 'function public.import_memberships', 'purchase_date', 'purchase_type'])
      assert.ok(sql.includes(s), s);
  });

  /* ---------- STEP 3: group booking ---------- */
  const menu = run(`menuFor(${JSON.stringify(b0)})`); const svc = menu[0], opt = svc.options[0];
  const svc2 = menu[1] || svc, opt2 = (menu[1] ? menu[1].options[0] : svc.options[1] || opt);
  const v1 = `${svc.id}|${opt.duration}|${opt.price}`, v2s = `${svc2.id}|${opt2.duration}|${opt2.price}`;
  const open = run(`openOf(${JSON.stringify(b0)})`); const hm = m => pad2(Math.floor(m / 60)) + ':' + pad2(m % 60);
  await check('Ribbon "Guests" selector 1–6; 2+ renders per-guest Therapy / Start / Room / Therapist 1 / Therapist 2, name defaults to "<Guest 1> (Guest 2)"', async () => {
    assert.match(page, /<select id="aGuests" onchange="aGroupRender\(\)"[^>]*>\s*<option value="1">1 Guest<\/option>\s*<option value="2">2 Guests/);
    S.reset(); S.setVals({ dvBranch: b0, aSrv: v1, aTime: hm(open + 60), aName: 'Asha', aGuests: '2' });
    run('aGroupRender()'); const h = getEl('aGroupBox').innerHTML;
    for (const id of ['aRoom1', 'aG2Name', 'aG2Srv', 'aG2Time', 'aG2Room', 'aG2Ther', 'aG2Ther2']) assert.ok(h.includes(`id="${id}"`), id);
    assert.ok(h.includes('placeholder="Asha (Guest 2)"'), 'name default'); assert.ok(!h.includes('id="aG3Name"'));
    assert.equal(getEl('aGroupBox').classList.contains('hidden'), false); assert.equal(getEl('aG2Srv').value, v1, 'Guest 2 therapy should default to Guest 1\'s');
    assert.equal((h.match(/<option value="\d+">Room \d+<\/option>/g) || []).length, 2 * k, 'room options');
    getEl('aG2Srv').value = v2s; run('aGroupTotalRefresh()');
    assert.equal(run('aFormNet()'), opt.price + opt2.price);
    assert.ok(getEl('aGroupTotal').innerText.includes('Combined Group Total (2 guests): ' + money(opt.price + opt2.price)), getEl('aGroupTotal').innerText);
    getEl('aGuests').value = '1'; run('aGroupRender()'); assert.equal(getEl('aGroupBox').classList.contains('hidden'), true); assert.equal(run('aFormNet()'), opt.price);
    await sleep(5);
  }, defLine('aGroupRender'));
  await check('Couples stays ONE booking (Guests = 1 + 2nd therapist): no [[GRP]] tag', async () => {
    S.reset(); run('dvLoad=async function(){}');
    S.setVals({ dvBranch: b0, aSrv: v1, aTime: hm(open + 30), aName: 'Couple', aPhone: '9876543210', aSource: 'walkin', aPayMethod: 'cash', aGuests: '1' });
    mock.rpc = n => n === 'staff_create_booking' ? { data: { status: 'ok', id: 'c1', ref: 'R1' }, error: null } : { data: 'ok', error: null };
    mock.handler = (table) => ({ data: table === 'bookings' ? { id: 'c1' } : [], error: null });
    await run('dvAddBooking')(makeEl('btn'));
    const w = mock.calls.filter(c => c.rpc === 'staff_create_booking' || (c.table === 'bookings' && c.op === 'insert'));
    assert.equal(w.length, 1); const notes = w[0].rpc ? w[0].args.p_notes : w[0].args[0].notes; assert.ok(!/GRP/.test(notes), notes);
  }, defLine('dvAddBooking'));
  await check('group of 2 → 2 linked bookings ([[GRP:id:PRIMARY]] / [[GRP:id:CHILD]]): own therapy, start, room, therapist; single payment mode; child ₹0 extras', async () => {
    S.reset(); run('dvLoad=async function(){}');
    const r2 = Math.min(2, k);
    S.setVals({ dvBranch: b0, aSrv: v1, aTime: hm(open + 60), aName: 'Asha', aPhone: '9876543210', aSource: 'walkin', aPayMethod: 'upi', aGuests: '2',
      aAddon: '', aAddonAmt: '0', aDiscText: '', aDiscAmt: '0', aTher: '', aTher2: '',
      aRoom1: '1', aG2Name: '', aG2Srv: v2s, aG2Time: hm(open + 90), aG2Room: String(r2), aG2Ther: 'th-b', aG2Ther2: '' });
    getEl('aG2Ther')._cands = [{ id: 'th-b', name: 'Bina', ok: true }]; getEl('aG2Ther2List')._cands = [];
    let seq = 0;
    mock.rpc = n => n === 'staff_create_booking' ? { data: { status: 'ok', id: 'g' + (++seq), ref: 'R' + seq }, error: null } : { data: 'ok', error: null };
    mock.handler = (table, ops) => ({ data: table === 'bookings' && ops.some(o => o[0] === 'insert') ? { id: 'g' + (++seq) } : [], error: null });
    await run('dvAddBooking')(makeEl('btn'));
    const w = mock.calls.filter(c => c.rpc === 'staff_create_booking' || (c.table === 'bookings' && c.op === 'insert'))
      .map(c => c.rpc ? { notes: c.args.p_notes, name: c.args.p_name, start: c.args.p_start, srv: c.args.p_service, pm: c.args.p_payment_method, addon: c.args.p_addon_amt, disc: c.args.p_discount_amt }
                      : { notes: c.args[0].notes, name: c.args[0].name, start: c.args[0].start_min, srv: c.args[0].service_id, addon: c.args[0].addon_amt });
    assert.equal(w.length, 2, 'expected 2 bookings; alerts=' + JSON.stringify(dialogs.alerts));
    const g1 = /\[\[GRP:([A-Za-z0-9]+):PRIMARY\]\]/.exec(w[0].notes), g2 = /\[\[GRP:([A-Za-z0-9]+):CHILD\]\]/.exec(w[1].notes);
    assert.ok(g1 && g2 && g1[1] === g2[1], 'group tags: ' + w[0].notes + ' / ' + w[1].notes);
    assert.deepEqual([w[0].name, w[1].name], ['Asha', 'Asha (Guest 2)']);
    assert.deepEqual([w[0].start, w[1].start, w[0].srv, w[1].srv], [open + 60, open + 90, svc.id, svc2.id]);
    assert.equal(w[1].addon, 0); if (v2) { assert.deepEqual([w[0].pm, w[1].pm, w[1].disc], ['upi', 'upi', 0]); }
    const rooms = mock.calls.filter(c => c.rpc === 'assign_room').map(c => [c.args.p_booking_id, c.args.p_room]);
    assert.deepEqual(rooms, [['g1', 1], ['g2', r2]], JSON.stringify(rooms));
    const th = mock.calls.filter(c => c.rpc === 'assign_therapist').map(c => [c.args.p_booking_id, c.args.p_therapist_id, c.args.p_slot]);
    assert.deepEqual(th, [['g2', 'th-b', 'primary']], JSON.stringify(th));
    assert.ok(dialogs.alerts[0].includes('GROUP (2)'), dialogs.alerts[0]); assert.equal(getEl('aGuests').value, '1', 'Guests not reset');
  }, defLine('dvAddBooking'));
  await check('group booking refuses Membership as the group payment (covers one guest only)', async () => {
    S.reset(); run('dvLoad=async function(){}');
    S.setVals({ dvBranch: b0, aSrv: v1, aTime: hm(open + 60), aName: 'Asha', aPhone: '9876543210', aPayMethod: 'membership', aGuests: '2', aG2Srv: v2s, aG2Time: hm(open + 60) });
    await run('dvAddBooking')(makeEl('btn'));
    assert.equal(mock.calls.filter(c => c.rpc === 'staff_create_booking' || c.op === 'insert').length, 0); assert.match(dialogs.alerts[0] || '', /one guest only/);
  }, defLine('dvAddBooking'));

  const P = bk({ id: 'GP', loc_id: b0, start_min: open + 60, price: 2000, payment_method: 'pending', notes: 'Walk-in[[GRP:G9:PRIMARY]]', name: 'Asha', room_no: 1 });
  const C = bk({ id: 'GC', loc_id: b0, start_min: open + 60, price: 1500, payment_method: 'pending', notes: 'Group with Asha[[GRP:G9:CHILD]]', name: 'Asha (Guest 2)', room_no: Math.min(2, k) });
  await check('revenue: group counted ONCE (primary = 2000 + 1500, child = ₹0) — no double count in Net Revenue / Payment Modes', () => {
    const paidRows = [{ ...P, payment_method: 'upi' }, { ...C, payment_method: 'upi' }];
    assert.equal(run('bkNet')(paidRows[0], paidRows), 3500); assert.equal(run('bkNet')(paidRows[1], paidRows), 0);
    assert.deepEqual(JSON.parse(JSON.stringify(run('paymentModeTotals')(paidRows))), { upi: 3500 });
    run(`DV.rows=${JSON.stringify(paidRows)}; DV.mbrSales=[]`); run('dvKpi()');
    assert.ok(getEl('dvKpi').innerHTML.includes('Net Revenue</span> <span class="dv-kpi-v">' + money(3500) + '<'), 'KPI double counts');
  }, defLine('bkNet'));
  await check('Billing on a CHILD opens Guest 1\'s drawer; banner shows the Combined Group Total', () => {
    S.reset(); run(`DV.rows=${JSON.stringify([P, C])}`);
    run('dvBillingToggle')('GC'); assert.equal(run('dvDrawerKey'), 'GP|billing');
    const h = run('dvDrawerEl').innerHTML; assert.ok(h.includes('GROUP (2)') && h.includes('Combined Group Total ' + money(3500)), h.slice(0, 500));
  }, defLine('dvBillingToggle'));
  await check('settling the PRIMARY marks every guest paid (child mirrors the mode) and revenue stays 3500; Membership refused for groups', async () => {
    S.reset(); S.mock.rows.GP = { ...P }; S.mock.rows.GC = { ...C };
    run(`DV.rows=${JSON.stringify([P, C])}; dvLoad=async function(){}`);
    S.setVals({ 'bl-pm-GP': 'upi', 'bl-addon-GP': '', 'bl-addonamt-GP': '0', 'bl-disc-GP': '', 'bl-discamt-GP': '0', 'bl-mid-GP': '' });
    await run('dvBillingSave')('GP', makeEl('btn'));
    const upd = mock.calls.filter(c => c.rpc === 'update_booking_billing').map(c => [c.args.p_booking_id, c.args.p_payment_method]);
    assert.deepEqual(upd, [['GP', 'upi'], ['GC', 'upi']], JSON.stringify(upd) + ' alerts=' + JSON.stringify(dialogs.alerts));
    assert.equal(S.mock.rows.GC.payment_method, 'upi');
    assert.deepEqual(JSON.parse(JSON.stringify(run('paymentModeTotals')([S.mock.rows.GP, S.mock.rows.GC]))), { upi: 3500 });
    mock.calls.length = 0; S.setVals({ 'bl-pm-GP': 'membership', 'bl-mid-GP': 'm1' }); await run('dvBillingSave')('GP', makeEl('btn'));
    assert.equal(mock.calls.filter(c => c.rpc === 'update_booking_billing').length, 0); assert.match(dialogs.alerts.pop(), /one guest only/);
  }, defLine('dvBillingSave'));
  await check('cards: primary "GROUP (2)" (+ PENDING while unpaid); child "GROUP · Paid via Guest 1", no PENDING, keeps Edit + End Therapy; ledger child ₹0', () => {
    S.reset(); run(`DV.rows=${JSON.stringify([P, C])}; DV.branch=${JSON.stringify(b0)}; DV.date=${JSON.stringify(today)}; TH.roster=[]`); run('dvGrid()'); run('dvList()');
    const g = getEl('dvGrid').innerHTML; const cardOf = id => { const i = g.indexOf(`data-bid="${id}"`); return g.slice(i, g.indexOf('data-bid=', i + 10) > -1 ? g.indexOf('data-bid=', i + 10) : undefined); };
    const pc = cardOf('GP'), cc = cardOf('GC');
    assert.ok(pc.includes('GROUP (2)') && pc.includes('PENDING'), 'primary card');
    assert.ok(cc.includes('GROUP · Paid via Guest 1') && !cc.includes('PENDING'), 'child card');
    assert.ok(cc.includes(`dvCardAction('GC','edit'`) && cc.includes(`dvCardAction('GC','end'`), 'child lost Edit / End Therapy');
    const L = getEl('dvList').innerHTML; const rowOf = id => L.slice(L.indexOf(`id="bk-${id}"`), L.indexOf('</tr>', L.indexOf(`id="bk-${id}"`)));
    assert.ok(rowOf('GC').includes('Paid via Guest 1') && rowOf('GC').includes(money(0)), 'child ledger row');
    assert.ok(rowOf('GP').includes(money(3500)) && rowOf('GP').includes('GROUP (2)'), 'primary ledger row: ' + rowOf('GP'));
  }, defLine('dvGrid'));
}

/* ================================================================== AREA 13 — front-desk membership drawer, Admin sub-tabs + compact services, rooms */
async function area13(t, S) {
  curArea = 13; S.reset();
  const { run, getEl, mock, dialogs } = S;
  const v2 = S.cfg.backend === 'v2';
  const b0 = S.cfg.branches[0].id, b0name = S.cfg.branches[0].name; const k = run(`capOf(${JSON.stringify(b0)})`);
  const page = fs.readFileSync(path.join(builds[t].out, 'index.html'), 'utf8');
  const money = n => run(`money(${n})`);
  const today = ymd(new Date());
  const branchUuid = v2 ? UUID2 : b0;
  const withBranches = extra => (table, ops) => table === 'branches' ? { data: [{ id: UUID2 }], error: null } : (extra ? extra(table, ops) : { data: [], error: null });
  const restoreRooms = () => run(`ROOMS[${JSON.stringify(b0)}]=${k}; ROOM_NAMES[${JSON.stringify(b0)}]=[]; RM={branch:'',names:{}}`);

  /* ---------- STEP 1: + Membership on the Day View (front desk) ---------- */
  await check('Day View header has "+ Membership" (#dvMbrBtn → dvMbrOpen) and an inline Sell / Renew drawer with every field; bulk upload stays in Admin → Memberships', () => {
    const bar = (page.match(/<div id="dvTools"[\s\S]*?<\/div>/) || [''])[0];
    assert.match(bar, /<button id="dvMbrBtn" onclick="dvMbrOpen\(\)"[^>]*>\+ Membership<\/button>/, 'button not in the header tools');
    const dv = page.slice(page.indexOf('<div id="dvView"')); const dr = (dv.match(/<div id="dvMbrDrawer"[\s\S]*?id="dmbMsg"/) || [''])[0];
    assert.ok(dr, 'drawer not inside #dvView');
    for (const id of ['dmbHolder', 'dmbPhone', 'dmbCode', 'dmbType', 'dmbAmt', 'dmbPayMode', 'dmbSessions', 'dmbRemaining', 'dmbPurchase', 'dmbExpires', 'dmbBranchLbl']) assert.ok(dr.includes(`id="${id}"`), id);
    assert.match(dr, /id="dmbType"[^>]*><option value="new">New<\/option><option value="renewed">Renewed<\/option>/);
    assert.match(dr, /id="dmbPayMode"[^>]*><option value="cash">Cash<\/option><option value="upi">UPI<\/option><option value="card">Card<\/option>/);
    const adm = page.slice(page.indexOf('<section id="adSec_members"'), page.indexOf('<section id="adSec_therapists"'));
    assert.ok(adm.includes('id="mbrImportBox"') && !dv.includes('id="mbrImportBox"'), 'Excel / CSV upload must stay in Admin → Memberships only');
  });
  await check('front-desk role (staff) sees "+ Membership" on v2 but not the Admin tabs; legacy backend hides it', () => {
    S.reset(); run('dvApplyRole("staff")');
    assert.equal(getEl('dvMbrBtn').classList.contains('hidden'), !v2, 'dvMbrBtn'); assert.equal(getEl('mbrNewBtn').classList.contains('hidden'), !v2, 'mbrNewBtn');
    assert.equal(getEl('dvTabs').classList.contains('hidden'), true, 'front desk must not get Admin');
    run('dvApplyRole(null)'); assert.equal(getEl('dvMbrBtn').classList.contains('hidden'), true, 'still shown after logout');
  }, defLine('dvApplyRole'));
  await check('dvMbrOpen: drawer opens on Day View with the branch locked to the Day View branch and Purchase Date = today; "all" asks for one branch', () => {
    S.reset(); run(`DV.branch=${JSON.stringify(b0)}`); getEl('dvMbrDrawer').classList.add('hidden');
    run('dvMbrOpen()');
    if (!v2) { assert.equal(getEl('dvMbrDrawer').classList.contains('hidden'), true); return 'legacy: refused (v2 only)'; }
    assert.equal(getEl('dvMbrDrawer').classList.contains('hidden'), false); assert.equal(getEl('dmbBranchLbl').innerText, 'Branch: ' + b0name + ' (locked)');
    assert.equal(getEl('dmbPurchase').value, today);
    run('DV.branch="all"'); run('dvMbrOpen()'); assert.match(getEl('dmbMsg').innerText, /single branch/);
  }, defLine('dvMbrOpen'));
  await check('dvMbrSave (front desk): rpc save_membership_purchase for the Day View branch; header Net Revenue / Memberships / Payment Modes include the sale at once; drawer closes', async () => {
    S.reset(); mock.handler = withBranches();
    run('dvLoad=async function(){globalThis.__dvl=(globalThis.__dvl||0)+1}; globalThis.__dvl=0');
    run(`DV.date=${JSON.stringify(today)}; DV.branch=${JSON.stringify(b0)}; DV.rows=[${JSON.stringify(bk({ id: 'F1', loc_id: b0, start_min: 600, price: 1000, payment_method: 'cash' }))}]; DV.mbrSales=[]`);
    mock.rpc = n => n === 'save_membership_purchase' ? { data: { status: 'ok', code: 'M-21' }, error: null } : { data: 'ok', error: null };
    S.setVals({ dmbHolder: 'Front Desk Guest', dmbPhone: '9876543210', dmbCode: '', dmbType: 'new', dmbKind: 'membership', dmbAmt: '15000', dmbPayMode: 'upi',
      dmbSessions: '10', dmbRemaining: '', dmbPurchase: today, dmbExpires: '' });
    getEl('dvMbrDrawer').classList.remove('hidden');
    await run('dvMbrSave')(makeEl('btn'));
    const c = mock.calls.find(x => x.rpc === 'save_membership_purchase'); assert.ok(c, 'rpc not called: ' + getEl('dmbMsg').innerText);
    assert.deepEqual([c.args.p_branch_id, c.args.p_amount_paid, c.args.p_payment_mode, c.args.p_purchase_type, c.args.p_remaining_sessions, c.args.p_purchase_date],
      [branchUuid, 15000, 'upi', 'new', 10, today]);
    const h = getEl('dvKpi').innerHTML;
    assert.ok(h.includes('Net Revenue</span> <span class="dv-kpi-v">' + money(16000) + '<'), 'Net Revenue not updated: ' + h.slice(0, 300));
    assert.ok(h.includes('Memberships</span> <span class="dv-kpi-v">' + money(15000)), 'Memberships chip');
    assert.ok(h.includes(run('esc')('Cash ' + money(1000) + ' · UPI ' + money(15000))), 'Payment Modes');
    assert.equal(getEl('dvMbrDrawer').classList.contains('hidden'), true, 'drawer not closed'); assert.equal(run('globalThis.__dvl'), 1, 'day not reloaded');
    assert.equal(getEl('dmbHolder').value, '', 'fields not cleared');
  }, defLine('dvMbrSave'));
  await check('dvMbrSave keeps the drawer open with the reason on a refusal (code_exists) and never touches revenue', async () => {
    S.reset(); mock.handler = withBranches(); run('dvLoad=async function(){}');
    run(`DV.date=${JSON.stringify(today)}; DV.branch=${JSON.stringify(b0)}; DV.rows=[]; DV.mbrSales=[]`);
    mock.rpc = () => ({ data: { status: 'code_exists', code: 'M-3' }, error: null });
    S.setVals({ dmbHolder: 'X Y', dmbPhone: 'NA', dmbCode: 'M-3', dmbType: 'new', dmbAmt: '5000', dmbPayMode: 'cash', dmbSessions: '5', dmbPurchase: today });
    getEl('dvMbrDrawer').classList.remove('hidden');
    assert.equal(await run('dvMbrSave')(makeEl('btn')), null);
    assert.equal(getEl('dvMbrDrawer').classList.contains('hidden'), false); assert.match(getEl('dmbMsg').innerText, /Renewed/); assert.equal(run('DV.mbrSales.length'), 0);
  }, defLine('dvMbrSave'));

  /* ---------- STEP 2: Admin sub-tabs + compact services ---------- */
  await check('Admin sub-tabs: Services & Pricing · Rooms & Hours · Memberships & Import · Therapists; adTab shows exactly one section', () => {
    const tabs = [...page.matchAll(/<button id="adTab_(\w+)" onclick="adTab\('(\w+)'\)"[^>]*>([^<]+)<\/button>/g)].map(m => [m[1], m[2], m[3]]);
    assert.deepEqual(tabs, [['services', 'services', 'Services &amp; Pricing'], ['rooms', 'rooms', 'Rooms &amp; Hours'], ['members', 'members', 'Memberships &amp; Import'], ['therapists', 'therapists', 'Therapists']]);
    const mv = page.slice(page.indexOf('<div id="mpView"'), page.indexOf('<div id="dvView"'));
    for (const id of ['adSec_services', 'adSec_rooms', 'adSec_members', 'adSec_therapists', 'mpBody', 'mpHoursCard', 'rmCard', 'mbrAdminCard']) assert.ok(mv.includes(`id="${id}"`), id + ' not in the Admin view');
    S.reset(); run('adTherapistsLoad=async function(){}');
    for (const t2 of ['rooms', 'members', 'services']) {
      run(`adTab('${t2}')`);
      for (const x of ['services', 'rooms', 'members', 'therapists']) assert.equal(getEl('adSec_' + x).classList.contains('hidden'), x !== t2, t2 + ': ' + x);
      assert.equal(getEl('adTab_' + t2).classList.contains('ad-tab-on'), true);
    }
    run('adTherapistsLoad=__orig.adTherapistsLoad||adTherapistsLoad');
  }, defLine('adTab'));
  const model = () => {
    const menuCode = S.cfg.branches[0].menu;
    return { menus: [{ id: 'mn1', code: menuCode, name: 'Main Menu' }, { id: 'mn2', code: 'zz_other', name: 'Other Menu' }],
      services: [
        { id: 'sv1', menu_id: 'mn1', code: 'a', category: 'Signature', name: 'Royal Ritual', description: 'gold', sort: 1, active: true },
        { id: 'sv2', menu_id: 'mn1', code: 'b', category: 'Therapeutic', name: 'Deep Tissue', description: '', sort: 2, active: true },
        { id: 'sv3', menu_id: 'mn1', code: 'c', category: 'Relaxation', name: 'Swedish Calm', description: '', sort: 3, active: false },
        { id: 'sv4', menu_id: 'mn2', code: 'd', category: 'Signature', name: 'Elsewhere Only', description: '', sort: 1, active: true }],
      options: [
        { id: 'o1', service_id: 'sv1', duration_min: 60, price: 3500, active: true }, { id: 'o2', service_id: 'sv1', duration_min: 90, price: 5000, active: true },
        { id: 'o3', service_id: 'sv2', duration_min: 60, price: 3000, active: true }, { id: 'o4', service_id: 'sv2', duration_min: 90, price: 4200, active: false },
        { id: 'o5', service_id: 'sv3', duration_min: 45, price: 2000, active: true }, { id: 'o6', service_id: 'sv4', duration_min: 60, price: 1 , active: true }] };
  };
  const loadModel = () => {
    S.reset(); run('MP.canEdit=true; MP.filter=null'); const m = model();
    run(`MP.model=${JSON.stringify(m)}; MP.rows={}; for (const op of MP.model.options) MP.rows[op.id]={id:op.id,serviceId:op.service_id,duration:op.duration_min,orig:{price:op.price,active:!!op.active},raw:String(op.price),active:!!op.active};`);
  };
  await check('Services & Pricing: 2-column card grid at ≥1200px; every duration of a therapy on ONE row: [60m ₹3500 ✓] [90m ₹5000 ✓] [+ Duration] [Edit]', () => {
    assert.match(page, /<div id="mpBody" class="mp-grid"><\/div>/);
    assert.match(page, /@media \(min-width: 1200px\) \{[^}]*\.mp-grid \{ grid-template-columns: 1fr 1fr; \}/, '2-column rule at 1200px');
    loadModel(); run('mpRender()'); const h = getEl('mpBody').innerHTML;
    const cards = h.split('<div class="mp-card"').slice(1); assert.equal(cards.length, 3, 'expected the 3 therapies of the selected menu only');
    const c1 = cards[0]; const row = (c1.match(/<div class="mp-durs">([\s\S]*?)<\/div><\/div>/) || [])[1]; assert.ok(row, 'no single duration row');
    const order = ['id="mpRow_o1"', '<b>60m</b>', 'value="3500"', 'id="mpRow_o2"', '<b>90m</b>', 'value="5000"', '+ Duration', '>Edit<'].map(x => row.indexOf(x));
    assert.ok(order.every(p => p > -1), 'missing chip parts ' + JSON.stringify(order)); assert.deepEqual([...order].sort((a, b) => a - b), order, 'chip order');
    assert.ok(!/<div[^>]*mpRow_/.test(h), 'durations must be inline chips (span), not stacked rows');
    assert.ok(cards[1].includes('mp-dur-off') && cards[2].includes('switched off'), 'inactive duration / therapy markers');
    assert.ok(!h.includes('Elsewhere Only'), 'other menu leaked into this grid');
  }, defLine('mpRender'));
  await check('toolbar: Branch/Menu switcher, search and category pills (All + distinct categories) filter the grid; price edits still mark Save', () => {
    loadModel(); run('mpRender()');
    for (const br of S.cfg.branches.filter(x => x.menu === S.cfg.branches[0].menu)) assert.ok(getEl('mpMenuSel').innerHTML.includes(`value="${br.id}"`), 'switcher lists branch ' + br.id);
    const lastBr = S.cfg.branches[S.cfg.branches.length - 1].id; run(`LOCATIONS[LOCATIONS.length-1].menu='zz_other'`); run('mpRender()');   // give the last branch its own menu
    const pills = getEl('mpCatPills').innerHTML; assert.deepEqual([...pills.matchAll(/>([^<]+)<\/button>/g)].map(m => m[1]), ['All', 'Signature', 'Therapeutic', 'Relaxation']);
    assert.ok(/ad-pill ad-pill-on[^>]*>All</.test(pills));
    run(`mpFilter('cat','Therapeutic')`); let h = getEl('mpBody').innerHTML; assert.ok(h.includes('Deep Tissue') && !h.includes('Royal Ritual'), 'category filter');
    run(`mpFilter('cat','All'); mpFilter('q','royal')`); h = getEl('mpBody').innerHTML; assert.ok(h.includes('Royal Ritual') && !h.includes('Deep Tissue'), 'search');
    run(`mpFilter('q',''); mpFilter('menu',${JSON.stringify(lastBr)})`); h = getEl('mpBody').innerHTML; assert.ok(h.includes('Elsewhere Only') && !h.includes('Royal Ritual'), 'menu switch');
    run(`LOCATIONS[LOCATIONS.length-1].menu=${JSON.stringify(S.cfg.branches[S.cfg.branches.length - 1].menu)}`);
    run(`mpFilter('menu',${JSON.stringify(S.cfg.branches[0].id)})`); run(`mpEdit('o1','price','3700')`);
    assert.equal(getEl('mpSave').disabled, false); assert.equal(getEl('mpSave').innerText, 'Save 1 change'); assert.ok(getEl('mpRow_o1').classList.contains('mp-dur-dirty'));
    run('mpAddForSelected()'); assert.equal(run('MP.form.kind'), 'add'); assert.deepEqual(JSON.parse(JSON.stringify(run('MP.form.menus'))), [S.cfg.branches[0].menu]);
    run('MP.form=null; MP.model=null; MP.rows={}; MP.canEdit=false');
  }, defLine('mpFilter'));

  /* ---------- STEP 3: rooms ---------- */
  await check('Rooms & Hours → Room Management: one editable name per room + "+ Add Room"; only the last room has Remove', () => {
    S.reset(); restoreRooms(); run(`MP.canEdit=true; DV.branch=${JSON.stringify(b0)}`); run('rmRender()');
    const h = getEl('rmBody').innerHTML;
    for (let i = 1; i <= k; i++) assert.ok(h.includes(`id="rmName_${i}"`) && h.includes(`placeholder="Room ${i}"`), 'room ' + i);
    assert.equal((h.match(/>Remove</g) || []).length, k > 1 ? 1 : 0, 'Remove only on the last room'); assert.ok(h.includes('rmAdd(this)') && h.includes('+ Add Room'));
    assert.ok(!/confirm\(/.test(h), 'no browser confirm');
    assert.ok(getEl('rmBranch').innerHTML.includes(`value="${b0}"`));
  }, defLine('rmRender'));
  await check('rename Room 1 → "Couples Suite": rpc manager_update_branch_rooms(branch uuid, count, names) and the Room View header / ledger show the new name at once', async () => {
    S.reset(); restoreRooms(); mock.handler = withBranches();
    run(`MP.canEdit=true; DV.branch=${JSON.stringify(b0)}; DV.date=${JSON.stringify(today)}; DV.rows=[${JSON.stringify(bk({ id: 'RN1', loc_id: b0, start_min: 600, room_no: 1 }))}]; TH.roster=[]`);
    run('rmRender()'); run(`rmEdit(1,'Couples Suite')`); assert.equal(getEl('rmSaveBtn').disabled, false);
    assert.equal(await run('rmSaveNames')(makeEl('btn')), true, getEl('rmMsg').innerText);
    const c = mock.calls.find(x => x.rpc === 'manager_update_branch_rooms');
    assert.deepEqual([c.args.p_branch_id, c.args.p_rooms, c.args.p_room_names[0], c.args.p_room_names.length], [branchUuid, k, 'Couples Suite', k]);
    assert.equal(run(`roomName(${JSON.stringify(b0)},1)`), 'Couples Suite'); assert.equal(run(`roomName(${JSON.stringify(b0)},2)`), 'Room 2');
    assert.ok(getEl('dvGrid').innerHTML.includes('>Couples Suite<'), 'Room View header not renamed');
    assert.ok(getEl('dvList').innerHTML.includes('Couples Suite'), 'ledger not renamed');
    restoreRooms();
  }, defLine('rmSaveNames'));
  await check('"+ Add Room" appends Room N+1 (rpc count = N+1) and the Room View timeline renders the extra column immediately', async () => {
    S.reset(); restoreRooms(); mock.handler = withBranches();
    run(`MP.canEdit=true; DV.branch=${JSON.stringify(b0)}; DV.date=${JSON.stringify(today)}; DV.rows=[]; TH.roster=[]`);
    run('rmRender()'); run(`rmEdit(1,'VIP 1')`);
    assert.equal(await run('rmAdd')(makeEl('btn')), true, getEl('rmMsg').innerText);
    const c = mock.calls.find(x => x.rpc === 'manager_update_branch_rooms'); assert.deepEqual([c.args.p_rooms, c.args.p_room_names[0], c.args.p_room_names[k]], [k + 1, 'VIP 1', '']);
    assert.equal(run(`capOf(${JSON.stringify(b0)})`), k + 1);
    const g = getEl('dvGrid').innerHTML; assert.ok(g.includes(`>Room ${k + 1}<`) && g.includes('>VIP 1<'), 'new column / name missing');
    assert.ok(getEl('rmBody').innerHTML.includes(`id="rmName_${k + 1}"`), 'editor not refreshed');
    restoreRooms();
  }, defLine('rmAdd'));
  await check('Remove (last room) needs two clicks (inline arm, no confirm()); "room_in_use" refusal keeps the room; missing rpc → run migration', async () => {
    S.reset(); restoreRooms(); mock.handler = withBranches(); run(`MP.canEdit=true; DV.branch=${JSON.stringify(b0)}; DV.rows=[]; TH.roster=[]`);
    run(`ROOMS[${JSON.stringify(b0)}]=3`); run('rmRender()');
    const btn = makeEl('rm'); const arm = () => run('dvArmThen')(btn, 'Confirm remove?', () => run('rmRemoveLast')(btn));
    arm(); assert.equal(mock.calls.filter(x => x.rpc).length, 0, 'first click must only arm'); assert.equal(btn.innerHTML, 'Confirm remove?');
    mock.rpc = n => n === 'manager_update_branch_rooms' ? { data: 'room_in_use', error: null } : { data: 'ok', error: null };
    assert.equal(await arm(), false); assert.equal(run(`capOf(${JSON.stringify(b0)})`), 3); assert.match(getEl('rmMsg').innerText, /still has a booking/);
    mock.rpc = () => ({ data: 'ok', error: null }); btn.dataset.armed = '1';
    assert.equal(await arm(), true); assert.equal(run(`capOf(${JSON.stringify(b0)})`), 2);
    assert.equal(mock.calls.filter(x => x.rpc === 'manager_update_branch_rooms').pop().args.p_rooms, 2);
    assert.equal(dialogs.confirms.length, 0, 'browser confirm() used');
    mock.rpc = () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.manager_update_branch_rooms' } });
    assert.equal(await run('rmAdd')(makeEl('b')), false); assert.match(getEl('rmMsg').innerText, /20261206000100_branch_room_names\.sql/);
    restoreRooms();
  }, defLine('rmRemoveLast'));
  await check('room names survive reloads: get_catalog "rooms" + "roomNames" are applied on load (v2); tenant config is the fallback', async () => {
    S.reset(); restoreRooms();
    assert.equal(run(`roomName(${JSON.stringify(b0)},1)`), 'Room 1', 'fallback name');
    if (!v2) return 'legacy: tenant config only';
    mock.rpc = n => n === 'get_catalog' ? { data: { menus: {}, branches: [{ id: b0, rooms: k + 2, roomNames: ['Couples Suite', '', 'VIP 3'] }] }, error: null } : { data: 'ok', error: null };
    assert.equal(await run('loadLiveCatalog')(), true);
    assert.equal(run(`capOf(${JSON.stringify(b0)})`), k + 2); assert.equal(run(`roomName(${JSON.stringify(b0)},1)`), 'Couples Suite');
    assert.equal(run(`roomName(${JSON.stringify(b0)},2)`), 'Room 2'); assert.equal(run(`roomName(${JSON.stringify(b0)},3)`), 'VIP 3');
    restoreRooms(); run('MENU_LIST=CFG.menus; indexMenus()');
  }, defLine('applyBranchRooms'));
  await check('migration 20261206000100: branches.room_names + manager_update_branch_rooms (manager-only, room_in_use guard) + get_catalog roomNames', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261206000100_branch_room_names.sql'), 'utf8');
    for (const s of ['add column if not exists room_names text[]', 'function public.manager_update_branch_rooms', 'private.is_manager(v_tenant)', "'room_in_use'", "'roomNames', to_jsonb(b.room_names)"]) assert.ok(sql.includes(s), s);
  });
}

/* ================================================================== AREA 14 — Save Hours (branch uuid) + live hours on load */
async function area14(t, S) {
  curArea = 14; S.reset();
  const { run, getEl, mock, dialogs } = S;
  const v2 = S.cfg.backend === 'v2';
  const b0 = S.cfg.branches[0].id; const k = run(`capOf(${JSON.stringify(b0)})`);
  const orig = JSON.parse(JSON.stringify(run(`(({openMin,closeMin})=>({openMin,closeMin}))(branchOf(${JSON.stringify(b0)}))`)));
  const restore = () => run(`(b=>{b.openMin=${JSON.stringify(orig.openMin ?? null)};b.closeMin=${JSON.stringify(orig.closeMin ?? null)};if(b.openMin===null)delete b.openMin;if(b.closeMin===null)delete b.closeMin})(branchOf(${JSON.stringify(b0)}))`);
  const withBranches = (table) => table === 'branches' ? { data: [{ id: UUID2 }], error: null } : { data: [], error: null };
  const save = async (open, close, midnight, rpc) => {
    S.reset(); restore(); mock.handler = withBranches; if (rpc) mock.rpc = rpc;
    run(`MP.canEdit=true; DV.branch=${JSON.stringify(b0)}; DV.date=${JSON.stringify(ymd(new Date()))}; DV.rows=[]; TH.roster=[]`);
    S.setVals({ ['mpHoOpen_' + b0]: open, ['mpHoClose_' + b0]: close }); getEl('mpHoMidnight_' + b0).checked = midnight;
    await run('mpSaveHours')(b0, makeEl('btn'));
    return mock.calls.find(c => c.rpc === 'manager_update_branch_hours');
  };
  await check('Save Hours sends the branch UUID (same lookup as rooms / memberships), never the short code; 10:00 → 00:30 next day = 600 / 1470', async () => {
    const c = await save('10:00', '00:30', true);
    assert.ok(c, 'rpc not called; alerts=' + JSON.stringify(dialogs.alerts));
    assert.deepEqual([c.args.p_branch_id, c.args.p_open_min, c.args.p_close_min], [v2 ? UUID2 : b0, 600, 1470]);
    if (v2) assert.ok(/^[0-9a-f-]{36}$/.test(c.args.p_branch_id), 'not a uuid: ' + c.args.p_branch_id);
    assert.equal(run(`openOf(${JSON.stringify(b0)})`), 600); assert.equal(run(`closeOf(${JSON.stringify(b0)})`), 1470);
    assert.match(dialogs.alerts[0] || '', /10:00 AM – 12:30 AM \(next day\)/);
    assert.ok(mock.calls.some(c2 => c2.rpc === 'get_catalog') || !v2, 'hours not re-read from the database after saving');
    restore();
  }, defLine('mpSaveHours'));
  await check('Room View timeline uses the saved hours at once (first slot = new opening time, height = (close − open) × 2px)', async () => {
    await save('09:00', '21:00', false);
    run(`DV.rows=[]; dvGrid()`); const g = getEl('dvGrid').innerHTML;
    assert.ok(g.indexOf('>9:00 AM</div>') > -1 && g.indexOf('>8:30 AM</div>') === -1, 'time column does not start at 9:00 AM');
    assert.ok(g.includes(`height:${(1260 - 540) * 2}px`), 'grid height not (21:00 − 09:00) × 2');
    restore();
  }, defLine('mpSaveHours'));
  await check('Save Hours refusals (forbidden / invalid) are shown and leave the hours unchanged; closing after 06:00 next day refused before the database', async () => {
    const before = [run(`openOf(${JSON.stringify(b0)})`), run(`closeOf(${JSON.stringify(b0)})`)];
    await save('10:00', '22:00', false, n => ({ data: n === 'manager_update_branch_hours' ? 'forbidden' : 'ok', error: null }));
    assert.match(dialogs.alerts[0] || '', /only an owner or manager/); assert.deepEqual([run(`openOf(${JSON.stringify(b0)})`), run(`closeOf(${JSON.stringify(b0)})`)], before);
    const c = await save('10:00', '07:00', true); assert.equal(c, undefined, 'past-06:00 close reached the database'); assert.match(dialogs.alerts[0] || '', /06:00/);
    restore();
  }, defLine('mpSaveHours'));
  await check('on load, live branches.open_min / close_min from get_catalog override tenant.json (openOf / closeOf → Room View + guest slots); bad values ignored', async () => {
    S.reset(); restore();
    if (!v2) return 'legacy: tenant.json hours only';
    mock.rpc = n => n === 'get_catalog' ? { data: { menus: {}, branches: [{ id: b0, rooms: k, openMin: 540, closeMin: 1440 }, { id: 'nope', openMin: 1, closeMin: 2 }] }, error: null } : { data: 'ok', error: null };
    assert.equal(await run('loadLiveCatalog')(), true);
    assert.deepEqual([run(`openOf(${JSON.stringify(b0)})`), run(`closeOf(${JSON.stringify(b0)})`)], [540, 1440]);
    mock.rpc = n => n === 'get_catalog' ? { data: { menus: {}, branches: [{ id: b0, rooms: k, openMin: 900, closeMin: 800 }] }, error: null } : { data: 'ok', error: null };
    await run('loadLiveCatalog')(); assert.deepEqual([run(`openOf(${JSON.stringify(b0)})`), run(`closeOf(${JSON.stringify(b0)})`)], [540, 1440], 'invalid live hours applied');
    const slots = fs.readFileSync(path.join(JS_DIR, 'booking-form.js'), 'utf8');
    assert.ok(/const openAt = openOf\(bookingState\.location\.id\), closeAt = closeOf\(bookingState\.location\.id\)/.test(slots), 'guest slot generator must use openOf / closeOf');
    restore(); run('MENU_LIST=CFG.menus; indexMenus()');
  }, defLine('applyBranchHours'));
  await check('minsToText wraps past midnight: 1440 → 12:00 AM, 1470 → 12:30 AM (was "PM")', () => {
    assert.deepEqual([run('minsToText(1440)'), run('minsToText(1470)'), run('minsToText(720)'), run('minsToText(0)')], ['12:00 AM', '12:30 AM', '12:00 PM', '12:00 AM']);
  }, defLine('minsToText'));
}

/* ================================================================== AREA 15 — Manager & Front-Desk Guide (docs + in-app Guide button) */
async function area15(t, S) {
  curArea = 15; S.reset();
  const { run, getEl } = S;
  const page = fs.readFileSync(path.join(builds[t].out, 'index.html'), 'utf8');
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'manager-guide.html'), 'utf8');
  const md = fs.readFileSync(path.join(ROOT, 'MANAGER_GUIDE.md'), 'utf8');
  const tj = JSON.parse(fs.readFileSync(path.join(ROOT, 'tenants', t, 'tenant.json'), 'utf8'));
  const SECTIONS = ['Quick start &amp; screen overview', 'Therapist attendance &amp; rotation', 'Phone, walk-in &amp; group bookings',
    'Managing live sessions in the Room View', 'Selling, redeeming &amp; importing memberships', 'Admin controls', 'Daily checklist &amp; quick answers'];
  const MUST = ['Net Revenue', 'Discounts', 'Memberships', 'Payment Modes', 'Available', 'Busy', 'Not arrived', 'fewest sessions today', 'came in first',
    'BOOKING RIBBON', '4-digit', 'Couples', 'Group bookings (2–6 guests)', 'Combined Group Total', 'PENDING', 'Edit', 'Billing', 'Split', '5% GST', 'End Therapy',
    'No-Show', 'Cancel', 'Show Table View', 'CSV', '+ Membership', 'redemptions', 'Branch lock', 'Download Sample Template', 'Services &amp; Pricing',
    'Rooms &amp; Hours', 'Save Hours', '+ Add Room', 'Save room names'];
  await check('docs/manager-guide.html: standalone page, Warm Sand & Sage palette, @media print + @page A4 + print-color-adjust, all 7 sections', () => {
    assert.match(doc, /^<!DOCTYPE html>/); assert.match(doc, /<!-- GUIDE:START[\s\S]*<!-- GUIDE:END -->/);
    for (const c of ['#F5F3EE', '#FCFBF8', '#E2DDD5', '#2C2A29', '#3B6E5C']) assert.ok(doc.includes(c), c);
    assert.ok(/@media print/.test(doc) && /@page \{ size: A4/.test(doc) && /print-color-adjust: exact/.test(doc), 'print CSS');
    for (const s of SECTIONS) assert.ok(doc.includes(s), 'section: ' + s);
    const miss = MUST.filter(w => !doc.includes(w)); assert.equal(miss.length, 0, 'missing topics: ' + miss.join(', '));
    for (const c of ['Name', 'Contact', 'M-No', 'Amount', 'Sessions', 'SessionsRemaining', 'Purchase Date', 'ExpiryDate', 'New or Renewed']) assert.ok(doc.includes('<th>' + c + '</th>'), 'import column ' + c);
  });
  await check('MANAGER_GUIDE.md mirrors the guide: same 7 sections and the 9 import columns', () => {
    const heads = [...md.matchAll(/^## (\d)\. (.+)$/gm)].map(m => m[1]); assert.deepEqual(heads, ['1', '2', '3', '4', '5', '6', '7']);
    for (const s of SECTIONS) assert.ok(md.includes(s.replace(/&amp;/g, '&').replace(' in the Room View', '')), 'md section: ' + s);
    assert.ok(md.includes('| Name | Contact | M-No | Amount | Sessions | SessionsRemaining | Purchase Date | ExpiryDate | New or Renewed |'));
  });
  await check('build injects the guide block (readGuide) into #mgBody of the staff console; same text as docs/manager-guide.html', () => {
    const block = readGuide(); assert.ok(page.includes('<div id="mgBody" class="mg-scroll">' + block + '</div>'), 'guide not injected verbatim');
    const body = page.slice(page.indexOf('<div id="mgBody"')); for (const s of SECTIONS) assert.ok(body.includes(s), s);
    assert.ok(page.indexOf('id="mgModal"') > page.indexOf('<div id="dvModal"') && page.indexOf('id="mgModal"') < page.indexOf('<script src="config.js">'), 'modal must be a body-level sibling after #dvModal');
  }, 'scripts/build.mjs (readGuide)');
  await check('top-left console bar: "Guide" button right after the [Day View][Admin] tabs, before Branch, outside #dvTools (front desk + Admin view)', () => {
    const bar = (page.match(/<div class="sticky top-0 z-30 dv-bar[\s\S]*?<div id="mpView"/) || [''])[0];
    const pos = ['id="dvTabs"', 'id="dvGuideBtn"', 'id="dvTools"', 'id="dvBranch"', '>Refresh<'].map(x => bar.indexOf(x));
    assert.ok(pos.every(p => p > -1), JSON.stringify(pos)); assert.deepEqual([...pos].sort((a, b) => a - b), pos, 'order');
    assert.match(bar, /<button id="dvGuideBtn" onclick="dvGuideOpen\(\)"[^>]*>Guide<\/button>/);
  });
  await check('dvGuideOpen shows the scrollable guide modal (scrolled to top); Close / Escape / backdrop close it', () => {
    S.reset(); const m = getEl('mgModal'); m.classList.add('hidden'); getEl('mgBody').scrollTop = 500;
    assert.equal(run('dvGuideOpen()'), true); assert.equal(m.classList.contains('hidden'), false); assert.equal(getEl('mgBody').scrollTop, 0);
    assert.equal(run('dvGuideIsOpen()'), true); run('dvGuideClose()'); assert.equal(m.classList.contains('hidden'), true);
    const src = fs.readFileSync(path.join(JS_DIR, 'room-view.js'), 'utf8'); assert.ok(/e\.key === 'Escape' && dvGuideIsOpen\(\)\) dvGuideClose\(\)/.test(src), 'Escape');
    assert.match(page, /<div id="mgModal" class="hidden" role="dialog" aria-modal="true"[^>]*onclick="if\(event\.target===this\)dvGuideClose\(\)"/);
    assert.match(page, /<button id="mgPrintBtn" type="button" onclick="dvGuidePrint\(\)"[^>]*>Print \/ Save PDF<\/button>/);
  }, defLine('dvGuideOpen'));
  await check('Print / Save PDF prints ONLY the guide: body.mg-printing hides everything else during window.print(), then is removed', () => {
    S.reset(); const seen = []; S.ctx.print = () => seen.push(S.ctx.document.body.classList.contains('mg-printing'));
    getEl('mgModal').classList.add('hidden'); run('dvGuidePrint()');
    assert.deepEqual(seen, [true], 'class not set while printing'); assert.equal(S.ctx.document.body.classList.contains('mg-printing'), false, 'class left on');
    assert.equal(getEl('mgModal').classList.contains('hidden'), false, 'guide not opened for printing');
    assert.match(page, /body\.mg-printing > \*:not\(#mgModal\) \{ display: none !important; \}/); assert.match(page, /body\.mg-printing #mgModal \.mg-bar \{ display: none; \}/);
    delete S.ctx.print;
  }, defLine('dvGuidePrint'));
  await check('build-time hours label wraps past midnight (closeMin ≥ 1440 → AM), e.g. Thalasso 1470 → "12:30 AM"', () => {
    assert.deepEqual([buildMinsToText(1440), buildMinsToText(1470), buildMinsToText(690)], ['12:00 AM', '12:30 AM', '11:30 AM']);
    assert.ok(page.includes('Operating Hours: ' + buildMinsToText(tj.rules.openMin) + ' – ' + buildMinsToText(tj.rules.closeMin) + ' daily.'), 'hours text');
    if (tj.rules.closeMin >= 1440) assert.ok(!/Operating Hours: [^<]*PM daily/.test(page), 'past-midnight close shown as PM');
  }, 'scripts/build.mjs (minsToText)');
}


/* ================================================================== AREA 16 — Owner & Manager Dashboard */
const dashFx = pro => ({
  pro_unlocked: pro, period: { start: '2026-12-06', end: '2026-12-06', days: 1, prev_start: '2026-12-05', prev_end: '2026-12-05' },
  kpis: { net_revenue: 48200, prev_period_net_revenue: 40000, completed_sessions: 21, membership_redemptions: 4, avg_ticket: 2300, room_occupancy_pct: 62.5,
          membership_sales_amt: 15000, membership_sales_count: 3, gst_collected: 1250, discounts_amt: 2400, discounts_pct: 4.8, gross_amt: 50000 },
  payment_split: { cash: 18000, upi: 20200, card: 10000 },
  branches: [{ branch_id: 'b1', branch_name: 'Alpha Spa', revenue: 30000, sessions: 12, share_pct: 62.2, discounts: 1400, avg_ticket: 2500, occupancy_pct: 70 },
             { branch_id: 'b2', branch_name: 'Beta Spa', revenue: 18200, sessions: 9, share_pct: 37.8, discounts: 1000, avg_ticket: 2022, occupancy_pct: 50 }],
  top_services: [{ name: 'Thai Massage (60 Mins)', sessions: 9, revenue: 18000 }, { name: 'Deep Tissue (90 Mins)', sessions: 5, revenue: 15000 }],
  top_addons: [{ name: 'Hot Stone', sessions: 4, revenue: 2000 }],
  booking_sources: { phone: 8, walkin: 9, web: 4 },
  discount_reasons: [{ name: 'Loyalty', sessions: 3, amount: 1500 }, { name: 'Unspecified', sessions: 2, amount: 900 }],
  daily: [{ date: '2026-12-06', revenue: 48200, sessions: 21, discounts: 2400, mem_sales: 15000 }],
  therapist_scorecard: pro ? [{ therapist: 'Asha Verma', branch: 'b1', sessions: 8, utilization_pct: 74.5, requested_pct: 37.5, revenue: 16000, est_commission: 1600 }] : null,
  peak_bottlenecks: pro ? { by_day: [{ dow: 6, sessions: 9, occupancy_pct: 91 }, { dow: 2, sessions: 2, occupancy_pct: 38 }], by_hour: [{ hour: 18, sessions: 7, occupancy_pct: 88 }, { hour: 11, sessions: 1, occupancy_pct: 24 }] } : null,
  retention_alerts: pro ? { overdue_regulars_count: 14, overdue_regulars: [], expiring_memberships_count: 6, expiring_memberships: [],
                            lost_revenue: { noshow_count: 2, noshow_amt: 4200, cancelled_count: 3, cancelled_amt: 6800 } } : null
});
async function area16(t, S) {
  curArea = 16; S.reset();
  const { run, getEl, mock } = S;
  const v2 = S.cfg.backend === 'v2';
  const page = fs.readFileSync(path.join(builds[t].out, 'index.html'), 'utf8');
  const mig = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261206000200_owner_dashboard_and_pro_gate.sql'), 'utf8');
  const html = () => getEl('dbView').innerHTML;
  const open = async pro => {
    S.reset(); mock.rpc = (n, a) => n === 'get_dashboard_summary' ? { data: dashFx(pro), error: null } : { data: 'ok', error: null };
    run('dvApplyRole("owner")'); await run('dvTab')('dash'); await sleep(5);
  };
  await check('migration: pro_dashboard flag is service_role-write-only; get_dashboard_summary is owner/manager only and server-gates the Pro payload', () => {
    assert.match(mig, /create table if not exists public\.tenant_features[\s\S]*pro_dashboard\s+boolean not null default false/);
    assert.match(mig, /revoke all on public\.tenant_features from public, anon, authenticated;\s*grant select on public\.tenant_features to authenticated;/);
    assert.ok(!/grant (insert|update|delete|all)[^;]*public\.tenant_features to authenticated/i.test(mig), 'authenticated must not write the flag');
    assert.match(mig, /grant all\s+on public\.tenant_features to service_role/);
    assert.match(mig, /get_dashboard_summary\(\s*p_start_date date,\s*p_end_date\s+date,\s*p_branch_id\s+uuid default null/);
    assert.ok(mig.includes("raise exception 'Access denied: Owner or Manager required'") && /not private\.is_manager\(v_tenant\)/.test(mig));
    assert.match(mig, /revoke all on function public\.get_dashboard_summary\(date, date, uuid\) from public, anon;\s*grant execute[^;]*to authenticated;/);
    for (const key of ['therapist_scorecard', 'peak_bottlenecks', 'retention_alerts']) assert.match(mig, new RegExp("'" + key + "', case when v_pro then"), key + ' not gated by the flag');
    for (const key of ['net_revenue', 'completed_sessions', 'membership_redemptions', 'avg_ticket', 'room_occupancy_pct', 'membership_sales_amt', 'membership_sales_count', 'gst_collected', 'discounts_amt', 'discounts_pct', 'prev_period_net_revenue', 'share_pct']) assert.ok(mig.includes("'" + key + "'"), key);
  });
  await check('header: Dashboard button sits between Day View and Admin; #dbView container + drawer host exist', () => {
    const a = page.indexOf('id="dvTabDay"'), b = page.indexOf('id="dvTabDash"'), c = page.indexOf('id="dvTabPrices"');
    assert.ok(a > 0 && b > a && c > b, 'order Day View → Dashboard → Admin'); assert.match(page, /<button id="dvTabDash" onclick="dvTab\('dash'\)"[^>]*>Dashboard<\/button>/);
    assert.ok(page.includes('id="dbView"') && page.includes('id="dbDrawerHost"'));
    for (const c2 of ['#F5F3EE', '#FCFBF8', '#3B6E5C', '#B8965A']) assert.ok(page.includes(c2), c2);
  });
  await check('Dashboard tab: visible for owner & manager, hidden for front desk (v2); legacy backend never shows it', () => {
    for (const [role, shown] of [['owner', v2], ['manager', v2], ['frontdesk', false], ['staff', false], [null, false]]) {
      S.reset(); run(`dvApplyRole(${JSON.stringify(role)})`);
      assert.equal(!getEl('dvTabs').classList.contains('hidden'), shown, 'role ' + role);
    }
    S.reset(); run('dvApplyRole("frontdesk")'); run('mpShow("dash")'); assert.notEqual(run('MP.view'), 'dash', 'front desk must not reach the dashboard');
  }, defLine('mpShow'));
  await check('period ranges: Today / This Week (Mon→) / This Month / Last 30 Days', () => {
    const r = p => JSON.parse(run(`JSON.stringify(dbRange(${JSON.stringify(p)}, new Date(2026, 11, 6, 15, 0)))`));        // Sunday 6 Dec 2026
    assert.deepEqual(r('today'), ['2026-12-06', '2026-12-06']); assert.deepEqual(r('week'), ['2026-11-30', '2026-12-06']);
    assert.deepEqual(r('month'), ['2026-12-01', '2026-12-06']); assert.deepEqual(r('last30'), ['2026-11-07', '2026-12-06']);
  }, defLine('dbRange'));
  if (!v2) { record('dashboard flows (v2 only — legacy Thalasso backend has no dashboard)', true, '', 'skipped on legacy'); return; }

  await check('loads via get_dashboard_summary and renders 5 KPI cards, Payment & Branch split, Top Services & Add-ons, booking source', async () => {
    await open(false);
    const c = mock.calls.find(x => x.rpc === 'get_dashboard_summary'); assert.ok(c, 'rpc not called');
    assert.deepEqual([c.args.p_start_date, c.args.p_end_date, c.args.p_branch_id], [ymd(new Date()), ymd(new Date()), null]);
    const h = html();
    for (const l of ['Net Revenue', 'Completed', 'Avg Ticket', 'Membership Sales', 'Discounts']) assert.ok(h.includes(l), l);
    for (const id of ['dbKpi_revenue', 'dbKpi_sessions', 'dbKpi_ticket', 'dbKpi_membership', 'dbKpi_discounts']) assert.ok(h.includes('id="' + id + '"') && h.includes("dbDrill('" + id.slice(6) + "')"), id);
    assert.ok(h.includes(run('money(48200)')) && h.includes('▲ 20.5%'), 'net revenue + % vs previous'); assert.ok(h.includes('4 Mem. Redeemed') && h.includes('Room Occ 62.5%') && h.includes('3 sold') && h.includes('GST collected'));
    for (const x of ['Cash', 'UPI', 'Card', 'Alpha Spa', 'Beta Spa', 'Thai Massage', 'Hot Stone', 'Phone', 'Walk-in', 'Web']) assert.ok(h.includes(x), x);
    assert.ok(h.includes('Export CSV') && h.includes('This Week') && h.includes('Last 30 Days') && h.includes('All branches'));
    assert.equal(getEl('dbView').classList.contains('hidden'), false); assert.equal(run('MP.view'), 'dash');
  }, defLine('dbLoad'));
  await check('Pro suite LOCKED when pro_unlocked=false: 3 gold-PRO cards with the frosted "Contact Platform Admin" overlay, not clickable, no Pro data', async () => {
    await open(false); const h = html();
    assert.equal((h.match(/🔒 Pro Add-On — Contact Platform Admin to Unlock/g) || []).length, 3);
    assert.equal((h.match(/class="db-pro">PRO</g) || []).length, 3); assert.ok(!h.includes('Asha Verma') && !h.includes("dbDrill('therapists')"));
    await run('dbDrill')('therapists'); assert.equal(getEl('dbDrawerHost').innerHTML, '', 'locked card must not open a drawer');
  });
  await check('Pro suite UNLOCKED when pro_unlocked=true: live scorecard / peak / retention metrics, clickable cards, no lock overlay', async () => {
    await open(true); const h = html();
    assert.ok(!h.includes('Contact Platform Admin to Unlock'));
    assert.ok(h.includes('Asha Verma') && h.includes('74.5%') && h.includes('Sat · 91%') && h.includes('Tue · 38%') && h.includes('6pm · 88%') && h.includes('11am · 24%'));
    assert.ok(h.includes(run('money(4200)')) && h.includes(run('money(6800)')) && h.includes('14') && h.includes('Regulars overdue 45+ days'));
    for (const k of ['therapists', 'peaks', 'retention']) assert.ok(h.includes("dbDrill('" + k + "')"), k);
    await run('dbDrill')('therapists'); assert.ok(getEl('dbDrawerHost').innerHTML.includes('Therapist Scorecard'));
  });
  await check('clicking a KPI opens the drill-down drawer: Branch Comparison (rupee + share), Daily Trend SVG, Top Drivers and the Gemini button', async () => {
    await open(false); await run('dbDrill')('revenue');
    const d = getEl('dbDrawerHost').innerHTML; assert.equal(getEl('dbDrawerHost').classList.contains('hidden'), false);
    assert.ok(d.includes('Branch Comparison') && d.includes('Alpha Spa') && d.includes('Beta Spa') && d.includes('62% share') && d.includes('Daily Trend') && d.includes('<svg') && d.includes('<rect'));
    assert.ok(d.includes('Top services by revenue') && d.includes('Thai Massage'));
    assert.ok(d.includes('✨ Get Gemini AI Suggestions to Improve')); assert.equal(run('DB.drawer'), 'revenue');
    await run('dbDrill')('discounts'); assert.ok(getEl('dbDrawerHost').innerHTML.includes('Top discount reasons') && getEl('dbDrawerHost').innerHTML.includes('Loyalty'));
    run('dbDrawerClose()'); assert.equal(getEl('dbDrawerHost').classList.contains('hidden'), true);
  }, defLine('dbDrill'));
  await check('Gemini button: sends ONLY aggregated anonymised numbers (no guest / therapist names) and shows 3 tips; falls back to benchmark tips offline', async () => {
    await open(true); await run('dbDrill')('therapists');
    let sent = null; S.ctx.fetch = async (url, init) => { sent = { url, body: init.body }; return { ok: true, json: async () => ({ tips: ['Tip one', 'Tip two', 'Tip three'], source: 'gemini' }) }; };
    await run('dbAiSuggest')();
    assert.equal(sent.url, '/.netlify/functions/gemini-insights'); assert.ok(!/Asha|Verma|Alpha Spa|Beta Spa|phone|@/.test(sent.body), 'PII / names leaked: ' + sent.body);
    assert.ok(/Branch A/.test(sent.body) && /Therapist 1/.test(sent.body));
    const o = getEl('dbAiOut').innerHTML; assert.equal((o.match(/<li /g) || []).length, 3); assert.ok(o.includes('Tip one') && o.includes('Gemini suggestions'));
    delete S.ctx.fetch; await run('dbAiSuggest')();                       // no fetch → benchmark fallback
    const o2 = getEl('dbAiOut').innerHTML; assert.equal((o2.match(/<li /g) || []).length, 3); assert.ok(o2.includes('benchmark based'));
    S.ctx.fetch = async () => { throw new Error('offline'); }; await run('dbAiSuggest')(); assert.equal((getEl('dbAiOut').innerHTML.match(/<li /g) || []).length, 3); delete S.ctx.fetch;
    for (const k of ['revenue', 'sessions', 'ticket', 'membership', 'discounts', 'therapists', 'peaks', 'retention']) assert.equal(run(`dbFallbackTips(dbAiPayload(${JSON.stringify(k)}, DB.data)).length`), 3, k);
  }, defLine('dbAiSuggest'));
  await check('Export CSV builds a summary file; access-denied from the server is shown instead of data', async () => {
    await open(true); run('dbExportCsv()'); assert.ok(/net_revenue/.test(S.ctx.__lastBlob.text) && /Alpha Spa/.test(S.ctx.__lastBlob.text) && /Asha Verma/.test(S.ctx.__lastBlob.text));
    S.reset(); mock.rpc = () => ({ data: null, error: { message: 'Access denied: Owner or Manager required' } });
    run('dvApplyRole("owner")'); await run('dvTab')('dash'); await sleep(5); assert.ok(getEl('dbView').innerHTML.includes('Access denied: Owner or Manager required') && getEl('dbView').innerHTML.includes('id="dbError"'));
  }, defLine('dbExportCsv'));
  await check('netlify/functions/gemini-insights.mjs: reads GEMINI_API_KEY, calls gemini-2.5-flash, strips PII; benchmark answer without a key / on error', async () => {
    const src = fs.readFileSync(path.join(ROOT, 'netlify', 'functions', 'gemini-insights.mjs'), 'utf8');
    assert.ok(src.includes('process.env.GEMINI_API_KEY') && src.includes("'gemini-2.5-flash'"));
    const { handler } = await import(path.join(ROOT, 'netlify', 'functions', 'gemini-insights.mjs'));
    const ev = { httpMethod: 'POST', body: JSON.stringify({ metric: 'discounts', label: 'Discounts', kpis: { discounts_pct: 12 }, branches: [{ name: 'Branch A', value: 5, name2: 'x' }], drivers: [{ name: 'Loyalty', value: 9 }], guest_phone: '9999999999', guest_name: 'Priya' }) };
    delete process.env.GEMINI_API_KEY;
    let r = JSON.parse((await handler(ev)).body); assert.equal(r.source, 'benchmark'); assert.equal(r.tips.length, 3);
    process.env.GEMINI_API_KEY = 'test-key'; const realFetch = globalThis.fetch; let body = null;
    globalThis.fetch = async (u, init) => { body = init.body; assert.ok(/gemini-2\.5-flash:generateContent/.test(u)); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(['a', 'b', 'c', 'd']) }] } }] }) }; };
    r = JSON.parse((await handler(ev)).body); assert.deepEqual([r.source, r.tips], ['gemini', ['a', 'b', 'c']]);
    assert.ok(!/9999999999|Priya/.test(body), 'PII reached the model prompt');
    globalThis.fetch = async () => ({ ok: false, status: 500 }); r = JSON.parse((await handler(ev)).body); assert.equal(r.source, 'benchmark');
    globalThis.fetch = realFetch; delete process.env.GEMINI_API_KEY;
    assert.equal((await handler({ httpMethod: 'GET' })).statusCode, 405);
  });
}


/* ================================================================== AREA 17 — per-branch Services & Pricing + payment line on Room View cards */
async function area17(t, S) {
  curArea = 17; S.reset();
  const { run, getEl, mock, dialogs } = S;
  const v2 = S.cfg.backend === 'v2';
  const brs = S.cfg.branches.map(b => ({ id: b.id, menu: b.menu }));
  const restoreMenus = () => run(`${JSON.stringify(brs)}.forEach((b,i)=>{LOCATIONS[i].menu=b.menu})`);
  const perBranchModel = () => {                              // post-migration shape: every branch owns a menu
    S.reset(); run('MP.canEdit=true; MP.filter=null');
    brs.forEach((b, i) => run(`LOCATIONS[${i}].menu='pb_${b.id}'`));
    const m = { menus: brs.map((b, i) => ({ id: 'mn' + i, code: 'pb_' + b.id, name: 'Menu ' + b.id })),
      services: brs.map((b, i) => ({ id: 'sv' + i, menu_id: 'mn' + i, code: 'thai', category: 'Signature', name: 'Thai Massage', description: '', sort: 1, active: true })),
      options: brs.map((b, i) => ({ id: 'op' + i, service_id: 'sv' + i, duration_min: 60, price: 3000, active: true })) };
    run(`MP.model=${JSON.stringify(m)}; MP.rows={}; for (const op of MP.model.options) MP.rows[op.id]={id:op.id,serviceId:op.service_id,duration:op.duration_min,orig:{price:op.price,active:!!op.active},raw:String(op.price),active:!!op.active};`);
  };
  await check('migration 20261206000300 gives every branch its own menu (clones services + durations/prices; first branch keeps the original); get_catalog returns the menu per branch', () => {
    const m = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261206000300_per_branch_menus.sql'), 'utf8');
    assert.match(m, /row_number\(\) over \(partition by br\.menu_id order by br\.sort, br\.code\)/); assert.match(m, /continue when b\.rn = 1/);
    assert.match(m, /insert into public\.menus/); assert.match(m, /insert into public\.services/); assert.match(m, /insert into public\.service_options/); assert.match(m, /update public\.branches set menu_id = v_new where id = b\.id/);
    const c = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261206000100_branch_room_names.sql'), 'utf8');
    assert.ok(c.includes("'menu', m.code") && c.includes('join public.menus m on m.id = b.menu_id'), 'catalog must expose each branch\'s own menu');
  });
  await check('loadLiveCatalog applies each branch\'s own live menu code (tenant.json\'s shared code is overridden) → no "shared menu" flag, booking page uses the branch menu', async () => {
    if (!v2) return 'legacy backend: no live catalog';
    S.reset(); const a = brs[0].id, c = brs[brs.length - 1].id; if (a === c) return 'single-branch tenant';
    const catalog = { tenant: {}, menus: { shared_old: [{ id: 'x', cat: 'C', name: 'Old', options: [{ duration: 60, price: 1000 }] }], [`pb_${a}`]: [{ id: 'x', cat: 'C', name: 'A only', options: [{ duration: 60, price: 1100 }] }], [`pb_${c}`]: [{ id: 'x', cat: 'C', name: 'C only', options: [{ duration: 60, price: 1300 }] }] },
      branches: brs.map(b => ({ id: b.id, menu: b.id === a ? `pb_${a}` : b.id === c ? `pb_${c}` : 'shared_old' })) };
    mock.rpc = n => n === 'get_catalog' ? { data: catalog, error: null } : { data: 'ok', error: null };
    run(`${JSON.stringify(brs)}.forEach((b,i)=>{LOCATIONS[i].menu='thal_shared'})`);
    assert.equal(await run('loadLiveCatalog()'), true);
    assert.equal(run(`LOCATIONS[0].menu`), `pb_${a}`); assert.equal(run(`LOCATIONS[LOCATIONS.length-1].menu`), `pb_${c}`);
    assert.equal(run(`menuFor(${JSON.stringify(c)})[0].name`), 'C only'); assert.equal(run(`menuFor(${JSON.stringify(a)})[0].name`), 'A only');
    run('MP.canEdit=true; MP.filter=null'); run(`MP.model={menus:[{id:'m1',code:'pb_${a}',name:'A'},{id:'m2',code:'pb_${c}',name:'C'}],services:[],options:[]}`);
    assert.ok(run('mpMenusOrdered()').every(m => m.shared === 1), 'still flagged shared'); restoreMenus();
  }, defLine('loadLiveCatalog'));
  await check('Admin → Services & Pricing lists EVERY branch separately (value = branch id, no combined "A, B, C" entry)', () => {
    perBranchModel(); run('mpRender()'); const h = getEl('mpMenuSel').innerHTML;
    assert.equal((h.match(/<option /g) || []).length, brs.length, 'one option per branch');
    for (const b of S.cfg.branches) assert.ok(h.includes(`value="${b.id}"`) && h.includes(`>${b.name || b.shortName}`), b.id);
    assert.ok(!h.includes('shared menu') && !/ · /.test(h), 'no combined entry'); restoreMenus();
  }, defLine('mpMenusOrdered'));
  await check('editing one branch\'s price touches ONLY that branch: dirty row, save writes only its option, other branches keep their price', async () => {
    if (brs.length < 2) return 'single-branch tenant';
    perBranchModel(); run('mpRender()'); const last = brs.length - 1;
    run(`mpFilter('menu',${JSON.stringify(brs[last].id)})`); run(`mpEdit('op${last}','price','3800')`);
    assert.equal(getEl('mpSave').innerText, 'Save 1 change');
    mock.handler = (table, ops) => table === 'service_options' ? { data: [{ id: 'op' + last, price: 3800, active: true }], error: null } : { data: [], error: null };
    await run('mpSave')(makeEl('btn'));
    const ups = mock.calls.filter(c => c.table === 'service_options' && c.op === 'update');
    assert.equal(ups.length, 1, 'exactly one option written'); assert.ok(JSON.stringify(ups[0].ops).includes('"op' + last + '"') && JSON.stringify(ups[0].args).includes('3800'));
    assert.equal(run(`MP.model.options.find(o=>o.id==='op${last}').price`), 3800);
    for (let i = 0; i < last; i++) assert.equal(run(`MP.model.options.find(o=>o.id==='op${i}').price`), 3000, 'branch ' + brs[i].id + ' must be untouched');
    run(`mpFilter('menu',${JSON.stringify(brs[0].id)})`); assert.ok(getEl('mpBody').innerHTML.includes('value="3000"') && !getEl('mpBody').innerHTML.includes('value="3800"'));
    restoreMenus();
  }, defLine('mpSave'));
  await check('a menu still shared by several branches is flagged "⚠ shared menu" and saving asks for confirmation first', async () => {
    if (brs.length < 2) return 'single-branch tenant';
    S.reset(); run('MP.canEdit=true; MP.filter=null'); brs.forEach((b, i) => run(`LOCATIONS[${i}].menu='shared_x'`));
    run(`MP.model={menus:[{id:'mn0',code:'shared_x',name:'Shared'}],services:[{id:'sv0',menu_id:'mn0',code:'a',category:'Signature',name:'Thai',description:'',sort:1,active:true}],options:[{id:'op0',service_id:'sv0',duration_min:60,price:3000,active:true}]}; MP.rows={op0:{id:'op0',serviceId:'sv0',duration:60,orig:{price:3000,active:true},raw:'3000',active:true}}`);
    run('mpRender()'); assert.ok(getEl('mpMenuSel').innerHTML.includes('⚠ shared menu (' + brs.length + ' branches)'));
    run(`mpEdit('op0','price','3100')`); dialogs.confirms.length = 0; dialogs.confirms.push; S.ctx.confirm = m => { dialogs.confirms.push(String(m)); return false; };
    await run('mpSave')(makeEl('btn')); assert.ok(/still shared by \d+ branches/.test(dialogs.confirms[0] || ''), 'no shared warning');
    assert.equal(mock.calls.filter(c => c.table === 'service_options').length, 0, 'declined → nothing written');
    S.ctx.confirm = m => { dialogs.confirms.push(String(m)); return true; }; restoreMenus();
  });

  /* ---------- payment line on Room View cards ---------- */
  const b0 = S.cfg.branches[0].id, open0 = run(`openOf(${JSON.stringify(b0)})`);
  const pay = (o) => run(`dvCardPayText(${JSON.stringify(bk({ price: 3500, ...o }))}, [])`);
  const m$ = n => run(`money(${n})`);
  await check('dvCardPayText: single mode, split, partial, pending, membership and group guest', () => {
    assert.equal(pay({ payment_method: 'cash' }), 'Cash - ' + m$(3500)); assert.equal(pay({ payment_method: 'upi' }), 'UPI - ' + m$(3500)); assert.equal(pay({ payment_method: 'card' }), 'Card - ' + m$(3500));
    assert.equal(pay({ payment_method: 'upi', notes: 'x [[SP:cash:2000:upi:1500]]' }), 'Cash - ' + m$(2000) + ' · UPI - ' + m$(1500));
    assert.equal(pay({ payment_method: 'pending', notes: 'x [[PAID:1500:upi]]' }), 'UPI - ' + m$(1500) + ' · Pending ' + m$(2000));
    assert.equal(pay({ payment_method: 'pending' }), 'Pending - ' + m$(3500)); assert.equal(pay({ payment_method: 'membership' }), 'Membership');
    assert.equal(pay({ payment_method: 'cash', notes: '[[GRP:G1:CHILD]]' }), 'Group · Paid via Guest 1');
    assert.equal(pay({ payment_method: 'cash', addon_amt: 500, addon_text: 'Hot Stone', discount_amt: 200 }), 'Cash - ' + m$(3800), 'net of add-on and discount');
  }, defLine('dvCardPayText'));
  await check('Room View card shows the payment line (4th line, under the therapist, above the buttons); billing changes refresh it; short cards drop it before the buttons', () => {
    S.reset();
    const mk = (o) => bk({ loc_id: b0, room_no: 1, start_min: open0 + 60, therapist_id: null, therapist_name: 'Asha', price: 3500, ...o });
    const render = rows => { run(`DV.rows=${JSON.stringify(rows)}; DV.branch=${JSON.stringify(b0)}; DV.date=${JSON.stringify(ymd(new Date()))}`); run('dvGrid()'); return getEl('dvGrid').innerHTML; };
    let h = render([mk({ payment_method: 'cash', notes: 'None' })]);
    const i3 = h.indexOf('class="dv-cl3"'), i4 = h.indexOf('class="dv-cl4"'), ia = h.indexOf('class="dv-cacts"');
    assert.ok(i3 > 0 && i4 > i3 && ia > i4, 'order: therapist → payment → buttons'); assert.ok(h.includes('Cash - ' + m$(3500)));
    for (const x of ['>Edit<', '>Billing<', '>End Therapy<', '>No-Show<']) assert.ok(h.includes(x), x);
    const row = mk({ payment_method: 'pending', notes: 'None' }); h = render([row]); assert.ok(h.includes('Pending - ' + m$(3500)));
    h = render([{ ...row, payment_method: 'upi', notes: 'x [[SP:cash:2000:upi:1500]]' }]); assert.ok(h.includes('Cash - ' + m$(2000) + ' · UPI - ' + m$(1500)) && !h.includes('Pending - '), 'billing update refreshes the line');
    h = render([mk({ duration: 45, payment_method: 'cash' })]); assert.ok(h.includes('dv-cacts') && !h.includes('class="dv-cl4"'), '45-min card keeps the buttons');
    h = render([mk({ duration: 30, payment_method: 'cash' })]); assert.ok(!h.includes('dv-cacts'), '30-min card: no buttons');
    assert.match(fs.readFileSync(path.join(JS_DIR, 'billing.js'), 'utf8'), /dvLoad\(\);/, 'billing save reloads the day (card refresh)');
  }, defLine('dvGrid'));
}

/* ================================================================== AREA 18 — early-end room release hotfix */
async function area18(t, S) {
  curArea = 18; S.reset();
  const { run, getEl, mock, dialogs } = S; const b0 = S.cfg.branches[0].id;
  const today = ymd(new Date());
  const keep = run(`({ rooms: capOf(${JSON.stringify(b0)}) })`).rooms;
  run(`applyBranchRooms(${JSON.stringify(b0)}, 8, []); var _Date18 = Date, _load18 = dvLoad; Date = class extends _Date18 { constructor(...a) { if (a.length) super(...a); else { super(); this.setHours(12, 25, 0, 0); } } }; dvLoad = async function(){}`);
  const old = bk({ id: 'E1', loc_id: b0, start_min: 720, duration: 60, room_no: 6, payment_method: 'cash' });
  const nxt = bk({ id: 'N1', loc_id: b0, start_min: 745, duration: 60, room_no: null, payment_method: 'cash' });
  const load = rows => run(`DV.rows=${JSON.stringify(rows)}; DV.branch=${JSON.stringify(b0)}; DV.date='${today}'`);

  await check('End Therapy at 12:25 PM in Room 6 → a 12:25 PM booking is assigned to Room 6 at once', async () => {
    load([old, nxt]); mock.calls.length = 0; dialogs.alerts && (dialogs.alerts.length = 0); mock.rpc = () => ({ data: 'ok', error: null });
    await run('dvEndTherapy')('E1');
    assert.equal(run(`DV.rows.find(r=>r.id==='E1').actual_end_min`), 745);
    const pk = run('dvOpenRoomPicker')('N1', makeEl('a'));
    assert.ok(pk.innerHTML.includes(`dvAssignRoomFromGrid('N1',6,`), 'Room 6 still busy');
    await run('dvAssignRoomFromGrid')('N1', 6, pk);
    assert.ok(mock.calls.some(c => c.rpc === 'assign_room' && c.args.p_booking_id === 'N1' && c.args.p_room === 6));
    run(`DV.rows.find(r=>r.id==='N1').room_no=6`); run('dvGrid()');
    assert.ok(/height:48px;[^>]*dvCardClick\('E1'/.test(getEl('dvGrid').innerHTML), 'ended card still covers the new one');
  }, defLine('dvEndTherapy'));
  await check('double click while saving sends assign_room only once, and the picker stays shut', async () => {
    load([nxt]); mock.calls.length = 0;
    let release; mock.rpc = () => new Promise(r => { release = () => r({ data: 'ok', error: null }); });
    const p = run('dvAssignRoomFromGrid')('N1', 6); run('dvAssignRoomFromGrid')('N1', 7);
    assert.ok(!run('dvOpenRoomPicker')('N1', makeEl('a')), 'picker opened while saving');
    release(); await p;
    assert.equal(mock.calls.filter(c => c.rpc === 'assign_room').length, 1);
    assert.ok(run('dvOpenRoomPicker')('N1', makeEl('a')), 'lock not released'); run('dvCloseRoomPicker()');
  }, defLine('dvAssignRoomFromGrid'));
  await check('overlapping Unassigned bookings render side by side at 50%; a lone one keeps full width', () => {
    const u = (id, start_min) => bk({ id, loc_id: b0, start_min, duration: 60, room_no: null });
    load([u('A1', 720), u('A2', 750), u('A3', 900)]); run('dvGrid()'); const g = getEl('dvGrid').innerHTML;
    const css = id => (g.match(new RegExp(`data-bid="${id}"[^>]*style="([^"]*)"`)) || [])[1] || '';
    assert.ok(css('A1').includes('left:calc(0% + 2px);width:calc(50% - 4px)'), css('A1'));
    assert.ok(css('A2').includes('left:calc(50% + 2px);width:calc(50% - 4px)'), css('A2'));
    assert.ok(css('A3').includes('left:3px;right:3px'), css('A3'));
    assert.equal(g.split('flex:2;min-width:280px;').length - 1, 2, 'header and column widen together');
  }, defLine('dvLanes'));
  await check('migration releases ended sessions in both overlap guards', () => {
    const sql = fs.readFileSync(path.join(path.dirname(JS_DIR), '..', 'supabase/migrations/20261208000100_fix_ended_session_room_release.sql'), 'utf8');
    for (const x of ['tenant_id, actual_end_min on public.bookings', 'update public.bookings set actual_end_min = actual_end_min',
      'least(coalesce(actual_end_min, end_min), end_min))) with &&', 'and x.block_end_min > v_new_start']) assert.ok(sql.includes(x), x);
    assert.ok(!sql.includes('x.end_min) + v_buf'), 'old buffer after ended session');
  });
  await check('WhatsApp: message matches the agreed format, is copied, and opens WhatsApp Web; icon on live cards only', async () => {
    const w = bk({ id: 'WA1', loc_id: b0, start_min: 746, duration: 60, room_no: 6, service_name: 'Swedish Massage (60 Mins)', therapist_name: 'Sanjana', name: 'Secret Guest' });
    load([w]);
    const br = S.cfg.branches[0];
    const text = run('dvWaText(DV.rows[0])');
    assert.equal(text, `*New Session — ${br.shortName || br.name}*\n• *Room:* Room 6\n• *Therapy:* Swedish Massage (60 mins)\n• *Time:* 12:26 PM – 1:26 PM\n• *Therapist:* Sanjana`);
    assert.ok(run(`dvWaText({ ...DV.rows[0], room_no: null, therapist_name: null })`).includes('*Room:* To be assigned'));
    const got = {};
    S.ctx.__wa = got;
    run(`var _nav18 = navigator.clipboard, _open18 = window.open; navigator.clipboard = { writeText: async x => { __wa.copied = x; } }; window.open = u => { __wa.url = u; }`);
    await run('dvWhatsApp')('WA1');
    run('navigator.clipboard = _nav18; window.open = _open18');
    assert.equal(got.copied, text);
    assert.equal(got.url, 'https://web.whatsapp.com/send?text=' + encodeURIComponent(text));
    run('dvGrid()'); assert.ok(getEl('dvGrid').innerHTML.includes(`dvCardAction('WA1','wa',this)`));
    load([{ ...w, ended_early_at: 'x', actual_end_min: 750 }]); run('dvGrid()');
    assert.ok(!getEl('dvGrid').innerHTML.includes('class="dv-wa"'), 'ended card still offers New Session message');
  }, defLine('dvWhatsApp'));
  run(`Date = _Date18; dvLoad = _load18; applyBranchRooms(${JSON.stringify(b0)}, ${keep}, [])`);
}

/* ================================================================== AREA 19 — biometric receiver (biometric-receiver/, no network) */
async function area19(t) {
  curArea = 19;
  const core = await import(path.join(ROOT, 'biometric-receiver/lib/core.mjs'));
  const mem = new Map();
  const store = { get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => { mem.set(k, JSON.stringify(v)); }, delete: async k => { mem.delete(k); },
    list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) };
  const SN = 'PILOTTEST001', ENV = { RECEIVER_ADMIN_TOKEN: 'x'.repeat(32), DEMO_SUPABASE_ANON_KEY: 'test-anon-key', fetch: async () => new Response('"checked_in"') };   // never the network
  const T0 = Date.parse('2026-12-10T07:00:00Z');                       // 12:30 IST
  const call = async (fn, p, o = {}, ip = '198.51.100.10', now = T0) => { const r = await core[fn](new Request('https://rx.example' + p, o), { ip }, store, ENV, now); return [r.status, await r.text()]; };
  const ic = (p, o, ip, now) => call('handleIclock', '/iclock/' + p, o, ip, now);
  const AUTH = { authorization: 'Bearer ' + ENV.RECEIVER_ADMIN_TOKEN };
  // the pilot-like machine is created at run time, as in production (the committed seed is a disabled synthetic example)
  await call('handleAdmin', '/admin/devices/' + SN, { method: 'PUT', headers: AUTH, body: JSON.stringify({ label: 'K40 Pro pilot', tenant: 'labella', branch: 'def', enabled: true,
    allowedIps: ['198.51.100.0/24', '203.0.113.5'], allowedPins: { '9001': 'ABTest', '9002': 'Abd' }, forward: { url: 'https://abcdefghijklmnop.supabase.co', anonKeyEnv: 'DEMO_SUPABASE_ANON_KEY' } }) });
  await check('handshake: options ask for attendance punches only (no operation log, photos or fingerprints)', async () => {
    const [st, body] = await ic('cdata?SN=' + SN + '&options=all&pushver=2.4.1');
    assert.equal(st, 200); assert.ok(body.startsWith('GET OPTION FROM: ' + SN) && body.includes('TransFlag=TransData AttLog\n') && body.includes('OPERLOGStamp=9999') && body.includes('ATTPHOTOStamp=9999'), body);
  });
  await check('heartbeat OK; public status says CONNECTED with the serial masked; detail needs the token', async () => {
    assert.deepEqual(await ic('getrequest?SN=' + SN + '&INFO=Ver%206.60,3,5,12,192.168.1.14,10'), [200, 'OK']);
    const [, pub] = await call('handleStatus', '/status');
    assert.ok(pub.includes('CONNECTED') && pub.includes('…EST001') && !pub.includes(SN) && !pub.includes('198.51.100') && pub.includes('Ver 6.60'), pub);
    const [, det] = await call('handleStatus', '/status', { headers: { authorization: 'Bearer ' + ENV.RECEIVER_ADMIN_TOKEN } });
    assert.ok(det.includes(SN) && det.includes('Allowed IPs:   198.51.100.0/24'), det);
  });
  await check('punches: test mode stores only 9001 / 9002, once; old and clock-ahead punches are kept (never silently lost); other IDs and malformed counted', async () => {
    const att = ['9001\t2026-12-10 12:25:00\t0\t1\t0', '9002\t2026-12-10 12:26:00\t0\t1\t0', '9001\t2026-12-01 09:00:00\t0\t1\t0', '9001\t2026-12-10 13:30:00\t0\t1\t0', 'garbage', '1\t2026-12-10 12:27:00\t0\t1\t0'].join('\n');
    assert.equal((await ic('cdata?SN=' + SN + '&table=ATTLOG', { method: 'POST', body: att }))[0], 200);
    await ic('cdata?SN=' + SN + '&table=ATTLOG', { method: 'POST', body: att.split('\n')[0] });      // replayed punch
    const ev = [...mem.keys()].filter(k => k.startsWith('events/'));
    assert.equal(ev.length, 4, ev.join());
    const c = JSON.parse(mem.get('state/' + SN)).counts;
    assert.deepEqual([c.events_new, c.events_duplicate, c.events_too_old, c.events_future, c.events_malformed, c.events_pin_not_allowed], [4, 1, 1, 1, 1, 1]);
    const [, pub] = await call('handleStatus', '/status');
    assert.ok(pub.includes('new 4') && !pub.includes('9001') && !pub.includes('ABTest') && !pub.includes('12:26:00'), 'public page shows records: ' + pub);
    const [, det] = await call('handleStatus', '/status', { headers: { authorization: 'Bearer ' + ENV.RECEIVER_ADMIN_TOKEN } });
    assert.ok(det.includes('2026-12-10 12:26:00   ID 9002 Abd   check-in, fingerprint') && det.includes('ID 9001 ABTest') && !det.includes('ID 1 '), det);
    const [, viaQuery] = await call('handleStatus', '/status?token=' + ENV.RECEIVER_ADMIN_TOKEN);
    assert.ok(!viaQuery.includes('9001'), 'token accepted in the URL (would be logged)');
  });
  await check('fingerprint templates, user records and photos are dropped unread', async () => {
    const body = 'FP PIN=1\tFID=6\tTMP=SECRETTEMPLATE\nUSER PIN=1\tName=Asha';
    for (const tb of ['OPERLOG', 'BIODATA', 'ATTPHOTO', 'USERINFO']) assert.deepEqual(await ic('cdata?SN=' + SN + '&table=' + tb, { method: 'POST', body }), [200, 'OK']);
    const all = [...mem.values()].join(); assert.ok(!all.includes('SECRET') && !all.includes('Asha'), all);
  });
  await check('refused: unknown serial, IP outside the pinned block, plain HTTP, oversize upload, more than 120 requests a minute', async () => {
    assert.equal((await ic('getrequest?SN=OTHER12345'))[0], 404);
    assert.equal((await ic('getrequest?SN=' + SN, {}, '198.51.100.250'))[0], 200, 'rotated address inside the block');
    assert.equal((await ic('getrequest?SN=' + SN, {}, '198.51.101.1'))[0], 404, 'just outside the block');
    assert.equal((await ic('getrequest?SN=' + SN, {}, '203.0.113.5'))[0], 200, 'exact branch address');
    assert.equal((await ic('getrequest?SN=' + SN, {}, '203.0.113.6'))[0], 404, 'neighbour address');
    assert.equal((await core.handleIclock(new Request('http://rx.example/iclock/getrequest?SN=' + SN), { ip: '198.51.100.10' }, store, ENV, T0)).status, 404, 'HTTP');
    assert.equal((await ic('cdata?SN=' + SN + '&table=ATTLOG', { method: 'POST', body: 'x'.repeat(300000) }))[0], 413);
    let last; for (let i = 0; i < 125; i++) last = (await ic('getrequest?SN=' + SN, {}, '198.51.100.10', T0 + 60000))[0];
    assert.equal(last, 429);
    const r = JSON.parse(mem.get('state/' + SN)).refused; assert.ok(r.ip_not_allowed === 2 && r.not_https === 1 && r.rate_limited >= 5, JSON.stringify(r));
  });
  await check('admin API (token only) adds a 2nd machine at run time, disabled by default; a known serial from a new network is never trusted', async () => {
    assert.equal((await call('handleAdmin', '/admin/devices'))[0], 404, 'no token');
    const auth = { authorization: 'Bearer ' + ENV.RECEIVER_ADMIN_TOKEN };
    assert.equal((await call('handleAdmin', '/admin/devices/CPTEST0001', { method: 'PUT', headers: auth, body: JSON.stringify({ tenant: 'labella', branch: 'cp' }) }))[0], 200);
    assert.equal((await ic('getrequest?SN=CPTEST0001'))[0], 404, 'new machine answered before enabled');
    await call('handleAdmin', '/admin/devices/CPTEST0001', { method: 'PUT', headers: auth, body: JSON.stringify({ enabled: true }) });
    assert.equal((await ic('getrequest?SN=CPTEST0001', {}, '192.0.2.50'))[0], 404, 'first address learned from the serial alone');
    assert.equal(JSON.parse(mem.get('state/CPTEST0001')).lastRefusedIp, '192.0.2.50', 'refused address not kept for confirmation');
    for (const bad of [{ ipPolicy: 'learn' }, { ipPolicy: 'off' }, { allowedIps: ['not-an-ip'] }, { allowedPins: ['9001'] }, { opHours: { open: 660, close: 2200 } }])
      assert.equal((await call('handleAdmin', '/admin/devices/CPTEST0001', { method: 'PUT', headers: auth, body: JSON.stringify(bad) }))[0], 400, JSON.stringify(bad));
    assert.equal((await call('handleAdmin', '/admin/devices/CPTEST0001', { method: 'PUT', headers: auth, body: JSON.stringify({ opHours: { open: 660, close: 1470 } }) }))[0], 200, 'hours past midnight');
    assert.equal((await call('handleAdmin', '/admin/devices/X1', { method: 'PUT', headers: { authorization: 'Bearer wrong-token-wrong-token-wrong' }, body: '{}' }))[0], 404);
  });
  await check('forwarding: fresh test punches go to the demo backend once; failures retry; older punches never sent', async () => {
    const auth = { authorization: 'Bearer ' + ENV.RECEIVER_ADMIN_TOKEN }, FS = 'FWDTEST01';
    const sent = []; let down = false;
    let refuse = false;
    const fakeFetch = async (url, o) => { if (/report_health/.test(url)) return new Response('"ok"'); if (down) throw new Error('offline'); if (refuse) return new Response('"unauthorized"', { status: 200 }); sent.push([url, JSON.parse(o.body), o.headers]); return new Response('"checked_in"', { status: 200 }); };
    const E2 = { ...ENV, fetch: fakeFetch };
    const up = (body, now = T0) => core.handleIclock(new Request('https://rx.example/iclock/cdata?SN=' + FS + '&table=ATTLOG', { method: 'POST', body }), { ip: '192.0.2.9' }, store, E2, now);
    await call('handleAdmin', '/admin/devices/' + FS, { method: 'PUT', headers: auth, body: JSON.stringify({ enabled: true, allowedIps: ['192.0.2.0/24'], allowedPins: { '9001': 'ABTest', '9002': 'Abd' } }) });
    assert.equal((await up('9001\t2026-12-10 12:20:00\t0\t1\t0')).status, 200);
    assert.equal(sent.length, 0, 'sent while forwarding was off');
    assert.equal((await call('handleAdmin', '/admin/devices/' + FS, { method: 'PUT', headers: auth, body: JSON.stringify({ forward: { url: 'http://evil.example', anonKey: 'x'.repeat(40) } }) }))[0], 400, 'non-Supabase URL accepted');
    await call('handleAdmin', '/admin/devices/' + FS, { method: 'PUT', headers: auth, body: JSON.stringify({ forward: { url: 'https://abcdefghijklmnop.supabase.co', anonKey: 'anon.' + 'k'.repeat(40) } }) });
    await up('9001\t2026-12-10 12:20:00\t0\t1\t0');                                         // old punch resent by the device
    assert.equal(sent.length, 0, 'a punch stored before forwarding was enabled got forwarded');
    const r1 = await up('9001\t2026-12-10 12:28:00\t0\t1\t0\n9002\t2026-12-10 12:28:30\t0\t1\t0\n5555\t2026-12-10 12:28:40\t0\t1\t0');
    assert.equal(r1.status, 200);
    assert.equal(sent.length, 2, 'only 9001 and 9002, once each');
    const [u, b, h] = sent[0];
    assert.ok(u === 'https://abcdefghijklmnop.supabase.co/rest/v1/rpc/biometric_checkin' && h.apikey.startsWith('anon.'), u);
    assert.ok(b.p_sn === FS && b.p_pin === '9001' && b.p_punched_at === '2026-12-10T06:58:00.000Z' && /^[0-9a-f]{64}$/.test(b.p_secret) && b.p_event_key === core.eventKey(FS, { pin: '9001', time: '2026-12-10 12:28:00', status: '0', verify: '1' }), JSON.stringify(b));
    assert.equal(sent[1][1].p_secret, b.p_secret, 'secret must be stable per device');
    await up('9001\t2026-12-10 12:28:00\t0\t1\t0');
    assert.equal(sent.length, 2, 'duplicate re-forwarded');
    down = true;
    assert.equal((await up('9002\t2026-12-10 12:29:00\t0\t1\t0')).status, 200, 'stored durably = acknowledged even while the database is down');
    const pk = [...mem.keys()].filter(k => k.startsWith('pending/' + FS + '/'));
    assert.equal(pk.length, 1, 'punch must stay pending for the monitor');
    down = false; refuse = true;
    await core.runMonitor(store, E2, T0 + 60000);
    assert.equal([...mem.keys()].filter(k => k.startsWith('pending/' + FS + '/')).length, 1, 'secret not provisioned yet: must stay pending');
    refuse = false;
    await core.runMonitor(store, E2, T0 + 90000);
    assert.equal(sent.length, 2, 'retried before its backoff');
    await core.runMonitor(store, E2, T0 + 10 * 60000);
    assert.equal(sent.length, 3, 'monitor did not deliver the pending punch exactly once');
    assert.equal([...mem.keys()].filter(k => k.startsWith('pending/' + FS + '/')).length, 0, 'pending marker left behind');
    await up('9002\t2026-12-10 12:29:00\t0\t1\t0', T0 + 11 * 60000);
    assert.equal(sent.length, 3, 'a delivered punch was sent again');
    const [, det] = await call('handleStatus', '/status', { headers: auth });
    assert.ok(det.includes('-> checked_in') && !det.includes(b.p_secret), 'secret shown or result missing');
    const [, pub] = await call('handleStatus', '/status');
    const fw = pub.split('\n').filter(l => l.includes('Forwarding:'));
    assert.ok(!pub.includes(b.p_secret) && fw.some(l => l.includes('on (checked_in=3, failed=2)')), fw.join(' | '));
  });
  await check('monitor: online / unstable / offline / rejected / forwarding failed / delayed; thresholds from the 60-70 s heartbeat', () => {
    const d = { enabled: true }, T = T0, ago = s => new Date(T - s * 1000).toISOString(), none = { count: 0, oldestAgeS: 0 };
    assert.equal(core.computeHealth(d, { lastSeen: ago(65) }, none, T).state, 'online');
    assert.equal(core.computeHealth(d, { lastSeen: ago(200) }, none, T).state, 'unstable');
    assert.equal(core.computeHealth(d, { lastSeen: ago(30), gaps: [{ at: ago(1200), s: 400 }, { at: ago(600), s: 300 }] }, none, T).state, 'unstable');
    assert.equal(core.computeHealth(d, { lastSeen: ago(400) }, none, T).state, 'offline');
    assert.equal(core.computeHealth(d, { lastSeen: ago(400), lastRefused: { at: ago(20), why: 'ip_not_allowed' } }, none, T).state, 'rejected');
    assert.equal(core.computeHealth(d, { lastSeen: ago(30) }, { count: 2, oldestAgeS: 30 }, T).state, 'delayed');
    assert.equal(core.computeHealth(d, { lastSeen: ago(30), lastForwardFailAt: ago(10), lastForwardError: 'http_503' }, { count: 2, oldestAgeS: 900 }, T).state, 'forwarding_failed');
    assert.equal(core.computeHealth({ enabled: false }, {}, none, T).state, 'disabled');
  });
  await check('alerts: raised after 10 min inside branch hours only, deduplicated, escalated (1 h, then 6 h), recovery notice; health reported to the branch database', async () => {
    const auth = { authorization: 'Bearer ' + ENV.RECEIVER_ADMIN_TOKEN }, AS = 'ALERTTEST1', msgs = [], reports = [];
    const f = async (url, o) => { if (/hooks\.example/.test(url)) { msgs.push(JSON.parse(o.body).text); return new Response('ok'); }
      if (/report_health/.test(url)) { reports.push(JSON.parse(o.body)); return new Response('"ok"'); } return new Response('"checked_in"'); };
    const E3 = { ...ENV, fetch: f, ALERT_WEBHOOK_URL: 'https://hooks.example/x' };
    await call('handleAdmin', '/admin/devices/' + AS, { method: 'PUT', headers: auth, body: JSON.stringify({ enabled: true, allowedIps: ['192.0.2.0/24'], opHours: { open: 600, close: 1320 },
      forward: { url: 'https://abcdefghijklmnop.supabase.co', anonKeyEnv: 'DEMO_SUPABASE_ANON_KEY' } }) });
    await core.handleIclock(new Request('https://rx.example/iclock/getrequest?SN=' + AS), { ip: '192.0.2.1' }, store, E3, T0);   // 12:30 IST
    const run = m => core.runMonitor(store, E3, T0 + m * 60000);
    const only = () => msgs.filter(x => x.includes('…TTEST1') && !x.startsWith('DAILY') && !x.startsWith('NETWORK'));
    await run(5); assert.equal(only().length, 0, 'alert while online');
    await run(10); await run(15); assert.equal(only().length, 1, 'first alert after 2 bad checks');
    assert.ok(/OFFLINE/.test(only()[0]) && /Manual check-in remains available/.test(only()[0]), only()[0]);
    await run(20); await run(40); assert.equal(only().length, 1, 'duplicate alert');
    await run(80); assert.equal(only().length, 2, 'no reminder after 1 h'); assert.ok(/REMINDER 2/.test(only()[1]));
    await run(200); assert.equal(only().length, 2, 'reminder too soon');
    await core.handleIclock(new Request('https://rx.example/iclock/getrequest?SN=' + AS), { ip: '192.0.2.1' }, store, E3, T0 + 300 * 60000);
    await run(301); assert.equal(only().length, 3); assert.ok(/RECOVERED/.test(only()[2]), only()[2]);
    const lastR = reports.filter(r => r.p_sn === AS).pop();
    assert.ok(lastR && lastR.p_state === 'online' && !JSON.stringify(lastR.p_detail).includes('192.0.2'), JSON.stringify(lastR));
    await run(720); await run(725); await run(730);                                  // 00:30-00:40 IST: outside branch hours
    assert.equal(only().length, 3, 'night-time alert');
    const h = JSON.parse((await call('handleAdmin', '/admin/devices/' + AS + '/health', { headers: auth }))[1]);
    assert.ok(h.alerts.length === 3 && h.transitions.length >= 2 && typeof h.uptimeOpHoursPct === 'number', JSON.stringify(h).slice(0, 300));
    const [, pub] = await call('handleStatus', '/status', {}, '1.1.1.1', T0 + 731 * 60000);
    assert.ok(/Monitoring:  OK/.test(pub), pub.slice(0, 200));
    const [, late] = await call('handleStatus', '/status', {}, '1.1.1.1', T0 + 780 * 60000);
    assert.ok(/Monitoring:  UNAVAILABLE/.test(late), 'stale monitor not flagged');
  });
  await check('remote commands: token only, allow-list, opt-in per machine, expire, delivered once, replayed or unknown replies ignored, restart refused in branch hours, audited', async () => {
    const auth = { authorization: 'Bearer ' + ENV.RECEIVER_ADMIN_TOKEN, 'content-type': 'application/json' }, CS = 'CMDTEST001';
    const post = (b, now = T0) => core.handleAdmin(new Request('https://rx.example/admin/devices/' + CS + '/commands', { method: 'POST', headers: auth, body: JSON.stringify(b) }), {}, store, ENV, now);
    const hb = (now = T0) => core.handleIclock(new Request('https://rx.example/iclock/getrequest?SN=' + CS), { ip: '192.0.2.2' }, store, ENV, now).then(r => r.text());
    await call('handleAdmin', '/admin/devices/' + CS, { method: 'PUT', headers: auth, body: JSON.stringify({ enabled: true, allowedIps: ['192.0.2.0/24'], opHours: { open: 600, close: 1320 } }) });
    assert.equal((await post({ command: 'INFO' })).status, 403, 'command accepted before it was enabled for the machine');
    assert.equal((await call('handleAdmin', '/admin/devices/' + CS, { method: 'PUT', headers: auth, body: JSON.stringify({ allowCommands: ['UPGRADE'] }) }))[0], 400, 'unsafe command enabled');
    await call('handleAdmin', '/admin/devices/' + CS, { method: 'PUT', headers: auth, body: JSON.stringify({ allowCommands: ['INFO', 'CHECK', 'REBOOT', 'ATTLOG_RESYNC'] }) });
    assert.equal((await core.handleAdmin(new Request('https://rx.example/admin/devices/' + CS + '/commands', { method: 'POST', body: '{"command":"INFO"}' }), {}, store, ENV, T0)).status, 404, 'no token');
    for (const bad of ['CLEAR DATA', 'UPGRADE', 'ENROLL_FP', 'DATA DELETE ATTLOG']) assert.equal((await post({ command: bad })).status, 400, bad);
    assert.equal((await post({ command: 'REBOOT' })).status, 409, 'restart accepted at 12:30 inside branch hours');
    const c1 = await (await post({ command: 'INFO', ttlMin: 5 })).json();
    assert.equal(await hb(), 'C:' + c1.id + ':INFO', 'command not delivered');
    assert.equal(await hb(T0 + 60000), 'OK', 'command delivered twice');
    const reply = 'ID=' + c1.id + '&Return=0&CMD=INFO\n~DeviceName=K40 Pro\nFWVersion=Ver 8.0.4.3\nUserCount=2\nSecretTemplate=XYZ';
    await core.handleIclock(new Request('https://rx.example/iclock/devicecmd?SN=' + CS, { method: 'POST', body: reply }), { ip: '192.0.2.2' }, store, ENV, T0 + 61000);
    const cmds = JSON.parse((await call('handleAdmin', '/admin/devices/' + CS + '/commands', { headers: auth }))[1]);
    assert.ok(cmds.find(c => c.id === c1.id).status === 'done', JSON.stringify(cmds));
    await core.handleIclock(new Request('https://rx.example/iclock/devicecmd?SN=' + CS, { method: 'POST', body: 'ID=' + c1.id + '&Return=-1&CMD=INFO' }), { ip: '192.0.2.2' }, store, ENV, T0 + 62000);
    await core.handleIclock(new Request('https://rx.example/iclock/devicecmd?SN=' + CS, { method: 'POST', body: 'ID=999&Return=0&CMD=REBOOT' }), { ip: '192.0.2.2' }, store, ENV, T0 + 62000);
    const st = JSON.parse(mem.get('state/' + CS));
    assert.ok(JSON.parse((await call('handleAdmin', '/admin/devices/' + CS + '/commands', { headers: auth }))[1]).find(c => c.id === c1.id).status === 'done', 'replayed reply changed the result');
    assert.ok(st.counts.command_replies_ignored === 2 && st.deviceInfo.DeviceName === 'K40 Pro' && !JSON.stringify(st).includes('XYZ'), JSON.stringify(st.deviceInfo));
    const c2 = await (await post({ command: 'CHECK', ttlMin: 1 })).json();
    assert.equal(await hb(T0 + 5 * 60000), 'OK', 'expired command delivered');
    assert.equal(JSON.parse((await call('handleAdmin', '/admin/devices/' + CS + '/commands', { headers: auth }))[1]).find(c => c.id === c2.id).status, 'expired');
    const night = Date.parse('2026-12-10T18:00:00Z');                                   // 23:30 IST
    const c3 = await (await post({ command: 'REBOOT' }, night)).json();
    assert.equal(await hb(night), 'C:' + c3.id + ':REBOOT');
    assert.equal((await post({ command: 'ATTLOG_RESYNC', from: '2026-12-01 00:00:00', to: '2026-12-10 00:00:00' })).status, 400, 'more than 7 days');
    const c4 = await (await post({ command: 'ATTLOG_RESYNC', from: '2026-12-10 00:00:00', to: '2026-12-10 23:59:59' }, night)).json();
    assert.equal(await hb(night + 60000), 'C:' + c4.id + ':DATA QUERY ATTLOG StartTime=2026-12-10 00:00:00\tEndTime=2026-12-10 23:59:59');
    const h = JSON.parse((await call('handleAdmin', '/admin/devices/' + CS + '/health', { headers: auth }))[1]);
    assert.ok(h.audit.filter(a => a.action === 'command_queued').length === 4 && h.audit.some(a => a.action === 'command_expired'), JSON.stringify(h.audit.map(a => a.action)));
  });
  await check('IP change: refused, remembered privately, approved only after a branch contact confirms from the branch network; audited; no redeploy', async () => {
    const auth = { authorization: 'Bearer ' + ENV.RECEIVER_ADMIN_TOKEN, 'content-type': 'application/json' }, IS = 'IPTEST0001', msgs = [];
    const E4 = { ...ENV, TELEGRAM_BOT_TOKEN: '123456:' + 'A'.repeat(35), TELEGRAM_CHAT_ID: '42', fetch: async (u, o) => { if (/api\.telegram\.org/.test(u)) msgs.push(JSON.parse(o.body).text); return new Response('{"ok":true,"result":{}}'); } };
    await call('handleAdmin', '/admin/devices/' + IS, { method: 'PUT', headers: auth, body: JSON.stringify({ enabled: true, label: 'IP test', allowedIps: ['198.51.100.1'] }) });
    const g = (ip, now = T0) => core.handleIclock(new Request('https://rx.example/iclock/getrequest?SN=' + IS), { ip }, store, E4, now).then(r => r.status);
    const adm = (p, b, m = 'POST') => core.handleAdmin(new Request('https://rx.example/admin/devices/' + IS + p, { method: m, headers: auth, body: b === undefined ? undefined : JSON.stringify(b) }), {}, store, E4, T0);
    assert.equal(await g('198.51.100.1'), 200);
    assert.equal(await g('203.0.113.77'), 404, 'new ISP address accepted on the serial alone');
    const [, pub] = await call('handleStatus', '/status');
    assert.ok(!pub.includes('203.0.113.77') && !pub.includes('198.51.100.1') && !/public IP changed/.test(pub), 'IP or change detail on the public page');
    assert.equal((await adm('/approve-ip', { ip: '203.0.113.77', replace: true })).status, 409, 'approved without branch confirmation');
    const link = await (await adm('/ip-confirmation', { replace: true })).json();
    const token = link.url.split('/').pop();
    assert.ok(link.url.startsWith('https://rx.example/confirm-network/') && token.length >= 32 && !JSON.stringify([...mem.keys()]).includes(token), 'token stored in clear');
    const conf = (m, ip) => core.handleConfirm(new Request(link.url, { method: m }), { ip }, store, E4, T0 + 60000);
    const pg = await conf('GET', '203.0.113.77'); const pgt = await pg.text();
    assert.ok(pg.status === 200 && /branch Wi-Fi/.test(pgt) && /method="post"/.test(pgt) && !pgt.includes('203.0.113'), pgt);
    assert.equal(await g('203.0.113.77'), 404, 'link preview (GET) approved the address');
    const mis = await (await conf('POST', '203.0.113.99')).text();
    assert.ok(/Not on the branch Wi-Fi/.test(mis), mis); assert.equal(await g('203.0.113.77'), 404, 'mobile-data confirmation accepted');
    const ok = await (await conf('POST', '203.0.113.77')).text();
    assert.ok(/Thank you/.test(ok), ok);
    assert.equal(await g('203.0.113.77', T0 + 120000), 200, 'confirmed address not approved'); assert.equal(await g('198.51.100.1', T0 + 120000), 404, 'old address kept after replace');
    assert.equal((await conf('POST', '203.0.113.77')).status, 410, 'one-time link reused');
    assert.ok(msgs.some(m => /BRANCH CONFIRMED NETWORK/.test(m)) && !msgs.join().includes('203.0.113'), msgs.join(' | '));
    const h = await (await adm('/health', undefined, 'GET')).json();
    const acts = h.audit.map(a => a.action);
    assert.ok(['ip_confirmation_created', 'ip_confirm_mismatch', 'ip_confirmed_by_branch', 'network_changed'].every(x => acts.includes(x)), acts.join());
    // second flow: branch confirms, admin approves explicitly (no pre-authorisation); five wrong attempts lock the link
    assert.equal(await g('192.0.2.200', T0 + 180000), 404);
    const l2 = await (await adm('/ip-confirmation', { autoApprove: false })).json();
    await core.handleConfirm(new Request(l2.url, { method: 'POST' }), { ip: '192.0.2.200' }, store, E4, T0 + 200000);
    assert.equal(await g('192.0.2.200', T0 + 240000), 404, 'approved without the admin step');
    assert.equal((await adm('/approve-ip', { ip: '192.0.2.200' })).status, 200);
    assert.equal(await g('192.0.2.200', T0 + 300000), 200);
    assert.equal(await g('192.0.2.201', T0 + 310000), 404);
    const l3 = await (await adm('/ip-confirmation', {})).json();
    for (let i = 0; i < 5; i++) await core.handleConfirm(new Request(l3.url, { method: 'POST' }), { ip: '198.51.100.99' }, store, E4, T0 + 320000);
    assert.equal((await core.handleConfirm(new Request(l3.url, { method: 'POST' }), { ip: '192.0.2.201' }, store, E4, T0 + 330000)).status, 410, 'link not locked after 5 wrong attempts');
  });
  await check('Telegram: link by one-time code, test message, alerts carry no staff, secret or network details; token never logged', async () => {
    const tg = [], sent = [];
    const TOK = '123456:' + 'B'.repeat(35);
    const f = async (u, o) => { tg.push(u); const b = o && o.body ? JSON.parse(o.body) : {};
      if (u.endsWith('/getMe')) return new Response('{"ok":true,"result":{"username":"cs_alerts_bot"}}');
      if (u.endsWith('/getUpdates')) return new Response(JSON.stringify({ ok: true, result: [{ message: { chat: { id: 7, type: 'private' }, text: 'hello' } }, { message: { chat: { id: 99, type: 'private' }, text: CODE } }] }));
      if (u.endsWith('/sendMessage')) { sent.push(b); return new Response('{"ok":true,"result":{}}'); }
      return new Response('{"ok":false}'); };
    let CODE = '';
    const E5 = { ...ENV, TELEGRAM_BOT_TOKEN: TOK, fetch: f };
    const post = p => core.handleAdmin(new Request('https://rx.example/admin/telegram/' + p, { method: 'POST', headers: AUTH }), {}, store, E5, T0);
    assert.equal((await core.handleAdmin(new Request('https://rx.example/admin/telegram/test', { method: 'POST' }), {}, store, E5, T0)).status, 404, 'no token');
    assert.equal((await core.handleAdmin(new Request('https://rx.example/admin/telegram/test', { method: 'POST', headers: AUTH }), {}, store, ENV, T0)).status, 409, 'no bot token configured');
    const lc = await (await post('link-code')).json(); CODE = lc.code;
    assert.ok(/^link-\d{6}$/.test(CODE) && lc.bot === '@cs_alerts_bot', JSON.stringify(lc));
    const ln = await (await post('link')).json();
    assert.ok(ln.ok && ln.delivered && sent[0].chat_id === 99 && /TEST/.test(sent[0].text), JSON.stringify([ln, sent]));
    assert.equal(JSON.parse(mem.get('config/telegram')).chatId, 99);
    assert.ok(tg.every(u => u.startsWith('https://api.telegram.org/bot' + TOK + '/')) && !JSON.stringify([...mem.values()]).includes(TOK), 'token stored or sent elsewhere');
    assert.ok((await (await post('test')).json()).delivered && sent.length === 2);
    const allText = sent.map(x => x.text).join(' ');
    assert.ok(!/ABTest|Abd|9001|secret|\d+\.\d+\.\d+\.\d+/.test(allText), allText);
  });
  await check('watchdog: monitor silent > 20 min is reported once via a machine heartbeat; restored notice when it runs again', async () => {
    const out = [], E6 = { ...ENV, MONITOR_ENABLED: '1', TELEGRAM_BOT_TOKEN: '123456:' + 'C'.repeat(35), TELEGRAM_CHAT_ID: '5',
      fetch: async (u, o) => { if (/sendMessage/.test(u)) out.push(JSON.parse(o.body).text); return new Response('{"ok":true,"result":{}}'); } };
    const W = 'WDTEST0001';
    await call('handleAdmin', '/admin/devices/' + W, { method: 'PUT', headers: AUTH, body: JSON.stringify({ enabled: true, allowedIps: ['192.0.2.0/24'] }) });
    const hb = now => core.handleIclock(new Request('https://rx.example/iclock/getrequest?SN=' + W), { ip: '192.0.2.3' }, store, E6, now);
    await store.setJSON('monitor/last-run', { at: new Date(T0 - 10 * 60000).toISOString() });
    await hb(T0); assert.equal(out.length, 0, 'alert while the monitor is fresh');
    await hb(T0 + 15 * 60000); assert.equal(out.length, 1, 'stale monitor not reported'); assert.ok(/MONITORING STOPPED/.test(out[0]), out[0]);
    await hb(T0 + 26 * 60000); await hb(T0 + 40 * 60000); assert.equal(out.length, 1, 'repeated within 6 h');
    await core.runMonitor(store, E6, T0 + 45 * 60000);
    assert.ok(out.some(x => /MONITORING RESTORED/.test(x)), out.join(' | '));
  });
  await check('daily reliability summary: heartbeats, intervals, outages (one explained by a restart), op-hours uptime, delivery, cost; missing checks are unknown, not up', async () => {
    const D = 'DAYTEST001', E7 = { ...ENV, fetch: async u => new Response(/report_health/.test(u) ? '"ok"' : '"checked_in"') };
    await call('handleAdmin', '/admin/devices/' + D, { method: 'PUT', headers: AUTH, body: JSON.stringify({ enabled: true, label: 'Day test', allowedIps: ['192.0.2.0/24'], opHours: { open: 660, close: 1470 },
      allowCommands: ['REBOOT'], forward: { url: 'https://abcdefghijklmnop.supabase.co', anonKeyEnv: 'DEMO_SUPABASE_ANON_KEY' } }) });
    const day0 = Date.parse('2026-12-11T00:00:00Z') - 330 * 60000;            // 11 Dec 00:00 IST
    const hb = t => core.handleIclock(new Request('https://rx.example/iclock/getrequest?SN=' + D), { ip: '192.0.2.4' }, store, E7, day0 + t * 1000);
    for (let t = 0; t < 86400; t += 60) {
      if (t > 12 * 3600 && t < 12 * 3600 + 600) continue;                       // 12:00-12:10: 10-minute outage inside branch hours
      if (t > 3 * 3600 && t < 3 * 3600 + 300) continue;                         // 03:00-03:05: 5-minute outage at night (after a restart)
      if (t === 3 * 3600) { await store.setJSON('state/' + D, { ...JSON.parse(mem.get('state/' + D)), lastRebootSentAt: new Date(day0 + t * 1000).toISOString() }); }
      await hb(t);
      if (t % 300 === 0 && t >= 6 * 3600) await core.runMonitor(store, E7, day0 + t * 1000 + 1000);     // monitor only from 06:00
    }
    const s = JSON.parse((await call('handleAdmin', '/admin/devices/' + D + '/daily?date=2026-12-11', { headers: AUTH }, '1.1.1.1', day0 + 86400000 + 1000))[1]);
    const d = s.data;
    assert.equal(d.disconnections, 2); assert.equal(d.unexplained, 1, 'restart-related outage counted as unexplained');
    assert.ok(d.longestS === 600 && d.intervalExpectedS === 60 && d.intervalAvgS === 61 && d.intervalMaxS === 600 && d.heartbeats === 1427, JSON.stringify(d));
    assert.equal(d.uptimePct, '99.1%', 'down 540 + 240 s of 86,400'); assert.equal(d.opUptimePct, '98.9%', 'down 540 s of 48,600 (11:00-00:30)');
    assert.ok(d.monitorChecks < d.expectedChecks && d.monitorUnknownChecks >= 70, 'missing monitor checks counted as up: ' + d.monitorChecks + '/' + d.expectedChecks);
    assert.ok(d.probesOk > 100 && d.cost.requests > 1400 && typeof d.cost.receiverCredits === 'number', JSON.stringify(d.cost));
    assert.ok(/DAILY RELIABILITY 2026-12-11/.test(s.text) && /MACHINE -> RECEIVER/.test(s.text) && /RECEIVER -> DATABASE/.test(s.text) && /missing, counted as unknown/.test(s.text), s.text);
    assert.ok(core.inHours({ opHours: { open: 660, close: 1470 }, tzOffsetMin: 330 }, Date.parse('2026-12-11T18:45:00Z')) && !core.inHours({ opHours: { open: 660, close: 1470 }, tzOffsetMin: 330 }, Date.parse('2026-12-11T19:15:00Z')), '00:15 IST inside / 00:45 IST outside');
  });
  await check('live roster is a per-client switch (off for La Bella and Thalasso); biometric migration off by default, no seed data', () => {
    for (const t of ['labella', 'thalasso']) assert.ok(!/liveRoster"\s*:\s*true/.test(fs.readFileSync(path.join(ROOT, 'tenants', t, 'tenant.json'), 'utf8')), t);
    const r = fs.readFileSync(path.join(ROOT, 'src/js/roster.js'), 'utf8');
    assert.ok(/if \(!FEATURES\.liveRoster \|\| !V2/.test(r), 'watcher not gated by the switch');
    assert.ok(/if \(!FEATURES\.liveRoster \|\| !V2 \|\| DV\.branch === 'all'\) \{ el\.classList\.add\('hidden'\)/.test(r) && /Manual check-in and check-out remain available/.test(r), 'fingerprint chip not gated or no manual fallback note');
    assert.ok(!/disabled\s*=|\.disabled = true/.test(r.slice(r.indexOf('async function thBioChip'), r.indexOf('function thInit'))), 'chip must never disable branch operations');
    assert.ok(/select\('state,reported_at'\)/.test(r), 'chip must read only state and time');
    const sql = fs.readFileSync(path.join(ROOT, 'supabase/demo/biometric_checkin.sql'), 'utf8');
    const bioMig = fs.readdirSync(path.join(ROOT, 'supabase/migrations')).filter(f => /biometric/.test(f));
    assert.deepEqual(bioMig, ['20261211000100_biometric_attendance.sql'], 'only the versioned production migration; the demo file must never be a migration');
    const mig = fs.readFileSync(path.join(ROOT, 'supabase/migrations', bioMig[0]), 'utf8');
    assert.ok(/enabled\s+boolean not null default false/.test(mig), 'branch switch must be off by default');
    assert.ok(/c_logout_after constant int := 10;/.test(mig) && /c_late_limit\s+constant interval := interval '15 minutes'/.test(mig), 'approved 10-minute rule / late limit changed');
    assert.ok(!/GED\d|values\s*\(\s*'[A-Za-z0-9]{8,}'|biometric_register_device\s*\(\s*'/.test(mig), 'migration must not contain devices, serials or seed data');
    assert.ok(/to service_role;/.test(mig) && !/biometric_register_device[^;]+to (anon|authenticated)/.test(mig), 'device registration is platform-admin only');
    for (const f of ['supabase/rollback/20261211000100_biometric_attendance_down.sql', 'supabase/tests/biometric_attendance_test.sql'])
      assert.ok(fs.existsSync(path.join(ROOT, f)), f + ' missing');
    assert.ok(/grant execute on function public\.biometric_checkin[^;]+to anon;/.test(sql) && /revoke all on public\.biometric_settings/.test(sql), 'grants');
    const seed = fs.readFileSync(path.join(ROOT, 'biometric-receiver/devices.seed.mjs'), 'utf8');
    assert.ok(!/GED\d|supabase\.co|fkfedcxoircwrmjuxrsv|fkklmjntbvrvbxhhficy|qryobcwajikgjwlwuyvp/.test(seed) && !/enabled:\s*true/.test(seed), 'committed seed must be a disabled synthetic example');
    const ips = seed.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g) || [];
    assert.ok(ips.every(x => /^(192\.0\.2|198\.51\.100|203\.0\.113)\./.test(x)), 'real network address in the seed: ' + ips);
    assert.ok(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').includes('docs/private/'), 'private notes not ignored');
  });
  await check('receiver is self-contained: no scheduler code, no Supabase, own netlify.toml', () => {
    const dir = path.join(ROOT, 'biometric-receiver');
    const files = ['lib/core.mjs', 'devices.seed.mjs', 'netlify/functions/iclock.mjs', 'netlify/functions/status.mjs', 'netlify/functions/admin.mjs', 'netlify/functions/monitor.mjs', 'netlify/functions/confirm.mjs', 'lib/netlify-store.mjs', 'netlify.toml'];
    for (const f of files) { const s = fs.readFileSync(path.join(dir, f), 'utf8'); assert.ok(!/@supabase|(?<!DEMO_)SUPABASE_|service_role|\.\.\/\.\.\/\.\.\/|src\/js/.test(s), f); }   // forwards only to a configured demo URL
    assert.ok(!fs.existsSync(path.join(ROOT, 'netlify/functions/adms.mjs')), 'old receiver still inside the scheduler site');
  });
}

/* ================================================================== run */
const runners = [area1, area2, area3, area4, area5, area6, area7, area8, area9, area10, area11, area12, area13, area14, area15, area16, area17, area18, area19];
for (const t of TENANTS) {
  curTenant = t;
  if (builds[t].err) { curArea = 0; record(`build ${t}`, false, builds[t].err); continue; }
  curArea = 0;
  await check(`build ${t}: dist/app.js + dist/index.html generated`, () => {
    for (const f of ['app.js', 'index.html', 'config.js']) assert.ok(fs.statSync(path.join(builds[t].out, f)).size > 1000, f + ' missing/empty');
    return `app.js ${fs.statSync(path.join(builds[t].out, 'app.js')).size} bytes`;
  });
  let S;
  try { S = makeSandbox(t); record(`load ${t} bundle in vm (no throw at load time)`, true); }
  catch (e) { record(`load ${t} bundle in vm`, false, e.stack.split('\n').slice(0, 3).join(' | ')); continue; }
  for (let i = 0; i < runners.length; i++) {
    if (runners[i] === area19 && t !== TENANTS[0]) continue;   // tenant-independent
    try { await runners[i](t, S); } catch (e) { curArea = i + 1; record('area crashed', false, e.stack.split('\n').slice(0, 4).join(' | ')); }
    await sleep(5);
  }
  try { S.run('clearTimeout(aTherTimer);clearTimeout(aTher2Timer)'); } catch {}
}

/* ------------------------------------------------------------------ report */
const C = { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', d: '\x1b[2m', x: '\x1b[0m' };
const out = [];
out.push('='.repeat(100), ' VERIFY-TODAY  —  functional verification (no network; Supabase mocked)', '='.repeat(100));
let fail = 0, pass = 0, warns = 0;
for (let a = 0; a <= 19; a++) {
  const rs = results.filter(r => r.area === a); if (!rs.length) continue;
  const aFail = rs.filter(r => !r.ok).length;
  out.push('', `${aFail ? C.r + '✗' : C.g + '✓'}${C.x} AREA ${a || '0'} — ${a ? AREAS[a] : 'build / load'}  ${C.d}(${rs.length - aFail}/${rs.length} pass)${C.x}`);
  for (const r of rs) {
    if (r.warn) warns++; else r.ok ? pass++ : fail++;
    out.push(`   ${r.warn ? C.y + 'WARN' : r.ok ? C.g + 'PASS' : C.r + 'FAIL'}${C.x} [${r.tenant}] ${r.name}`);
    if (r.warn) out.push(`        ${C.y}↳ KNOWN ISSUE (not counted as FAIL): ${r.detail}${C.x}`);
    if (r.note) out.push(`        ${C.d}${r.note}${C.x}`);
    if (!r.ok) out.push(`        ${C.y}↳ ${r.detail}${C.x}`);
  }
}
if (unhandled.length) { out.push('', `${C.r}UNHANDLED PROMISE REJECTIONS (${unhandled.length}):${C.x}`, ...unhandled.map(u => '   ' + u)); }
out.push('', '='.repeat(100), ` TOTAL: ${pass} PASS, ${fail} FAIL${warns ? `, ${warns} WARN (known issues)` : ''}${unhandled.length ? `, ${unhandled.length} unhandled rejection(s)` : ''}   (temp build dir: ${TMP})`, '='.repeat(100));
console.log(out.join('\n'));
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
process.exit(fail || unhandled.length ? 1 : 0);
