import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCatalog, buildTenant, sanitizeProfile, DEFAULT_PROFILE } from '../src/demo/tenant.ts';
import { parseCommand } from '../src/jarvis/parser.ts';
import { LATE_AFTER, checkSlot, findSlot, sampleDay, shiftStart, usualArrival } from '../src/demo/schedule.ts';
import { pickVoice } from '../src/jarvis/pickVoice.ts';
import jarvisSpeak from '../netlify/functions/jarvis-speak.js';
import { importDemo } from '../scripts/import-demo.mjs';
import crmLead from '../netlify/functions/crm-lead.js';
import crmAdmin from '../netlify/functions/crm-admin.js';
import { buildStages, estimateSeconds, introLine, readingMs, spokenDuration } from '../src/tour/script.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const apply = (text, p = DEFAULT_PROFILE) => sanitizeProfile({ ...p, ...parseCommand(text, p).patch });

test('the example sentence from the brief is understood', () => {
  const p = apply('I run a 2-branch spa in Delhi called Aura Wellness open 10 AM to 9 PM');
  assert.equal(p.name, 'Aura Wellness');
  assert.equal(p.category, 'spa');
  assert.equal(p.branches.length, 2);
  assert.deepEqual([...new Set(p.branches.map(b => b.city))], ['Delhi']);
  assert.deepEqual(p.branches.map(b => [b.openMin, b.closeMin]), [[600, 1260], [600, 1260]]);
});

test('other phrasings and starter pills', () => {
  const p = apply("We have three salons in Mumbai and Pune called Bella's Studio, 11:30am to midnight, 8 rooms");
  assert.equal(p.name, 'Bella’s Studio');
  assert.equal(p.category, 'salon');
  assert.equal(p.branches.length, 3);
  assert.equal(p.branches[0].closeMin, 1440);
  assert.equal(p.branches[0].rooms, 8);
  assert.equal(apply('Simulate a 3-branch chain').branches.length, 3);
  assert.equal(parseCommand('Test WhatsApp AI booking', DEFAULT_PROFILE).section, 'whatsapp');
  assert.equal(parseCommand('Show owner revenue dashboard', DEFAULT_PROFILE).section, 'dashboard');
  assert.equal(parseCommand('Customise for my spa', DEFAULT_PROFILE).section, 'customise');
  assert.equal(parseCommand('book a demo', DEFAULT_PROFILE).go, '/contact');
  assert.equal(parseCommand('blah', DEFAULT_PROFILE).patch, undefined);
});

test('sample day never double-books a room or therapist', () => {
  for (const category of ['spa', 'salon', 'wellness', 'clinic']) {
    const p = sanitizeProfile({ ...DEFAULT_PROFILE, category });
    const c = buildCatalog(p);
    const list = sampleDay(c, p);
    assert.ok(list.some(b => b.id === 'wa-guest'));
    const wa = list.find(b => b.id === 'wa-guest');
    assert.equal(checkSlot(list, c.branches[0], p.branches[0].therapists, 1080, wa.end - wa.start, wa.id).ok, true, '6 PM is free');
    for (const a of list) for (const b of list)
      if (a !== b && a.branch === b.branch && a.start < b.end && a.end > b.start) assert.ok(a.room !== b.room && a.therapist !== b.therapist);
    assert.equal(checkSlot(list, c.branches[0], 7, c.branches[0].closeMin - 30, 60).ok, false);
  }
});

test('British male voices are preferred in the requested order', () => {
  const v = (name, lang) => ({ name, lang });
  let rest = [v('Samantha', 'en-US'), v('Karen', 'en-AU'), v('Kate', 'en-GB'), v('Microsoft George - English (United Kingdom)', 'en-GB'),
    v('Google UK English Male', 'en-GB'), v('Arthur', 'en-GB'), v('Daniel', 'en-GB'), v('Daniel (Enhanced)', 'en_GB'), v('Anna', 'de-DE')];
  const order = [];
  for (let p; (p = pickVoice(rest)); rest = rest.filter(x => x !== p)) order.push(p.name.split(' - ')[0]);
  assert.deepEqual(order, ['Daniel (Enhanced)', 'Daniel', 'Arthur', 'Google UK English Male', 'Microsoft George', 'Kate', 'Karen', 'Samantha']);
});

test('voice function: guards its credits and sends the requested settings', async () => {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push([url, init]); return new Response('mp3', { status: 200 }); };
  const call = (body, origin = 'https://site.test', method = 'POST') => jarvisSpeak(new Request('https://site.test/api/jarvis-speak',
    { method, headers: { origin }, body: method === 'POST' ? JSON.stringify(body) : undefined }));
  try {
    delete process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_VOICE_ID;
    assert.equal((await call({ text: 'Hello' })).status, 503);
    process.env.ELEVENLABS_API_KEY = 'test-key';
    assert.equal((await call({ text: 'Hello' }, 'https://evil.test')).status, 403);
    assert.equal((await call(null, 'https://site.test', 'GET')).status, 405);
    assert.equal((await call({ text: 'x'.repeat(401) })).status, 400);
    assert.equal(calls.length, 0);
    const ok = await call({ text: 'Hello' });
    assert.equal(ok.headers.get('content-type'), 'audio/mpeg');
    assert.equal(calls[0][0], 'https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb');
    assert.deepEqual(JSON.parse(calls[0][1].body), { text: 'Hello', model_id: 'eleven_turbo_v2_5',
      voice_settings: { stability: 0.7, similarity_boost: 0.75, style: 0.15, use_speaker_boost: true } });
  } finally { globalThis.fetch = real; delete process.env.ELEVENLABS_API_KEY; }
});

test('voice player: one request per line, browser voice when the endpoint fails', async () => {
  const saved = { fetch: globalThis.fetch, window: globalThis.window, Audio: globalThis.Audio, U: globalThis.SpeechSynthesisUtterance };
  let requests = 0, plays = 0, spoken = 0, up = true;
  globalThis.fetch = async () => { requests++; return up ? new Response('mp3', { headers: { 'content-type': 'audio/mpeg' } }) : new Response('<html>', { status: 404 }); };
  globalThis.Audio = class { pause() {} async play() { plays++; } };
  globalThis.SpeechSynthesisUtterance = class {};
  globalThis.window = { speechSynthesis: { cancel() {}, speak() { spoken++; }, getVoices: () => [{ name: 'Daniel', lang: 'en-GB' }], addEventListener() {} } };
  try {
    const { speak } = await import('../src/jarvis/voice.ts');
    await speak('A stage line.', () => {});
    await speak('A stage line.', () => {});
    assert.deepEqual([requests, plays, spoken], [1, 2, 0]);
    up = false;
    await speak('Another line.', () => {});
    assert.equal(spoken, 1);
  } finally { Object.assign(globalThis, { fetch: saved.fetch, window: saved.window, Audio: saved.Audio, SpeechSynthesisUtterance: saved.U }); }
});

/* A throwaway copy of the engine, so nothing is written into the real tenants/ folder. */
test('an exported demo imports and passes the REAL scheduler build and seed generator', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-'));
  for (const f of ['scripts/build.mjs', 'scripts/gen-seed.mjs', 'src', 'docs/manager-guide.html']) fs.cpSync(path.join(repo, f), path.join(tmp, f), { recursive: true });
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  process.env.SUPABASE_URL = 'https://abcdefghij.supabase.co';
  process.env.SUPABASE_ANON_KEY = `${b64({ alg: 'HS256' })}.${b64({ ref: 'abcdefghij', role: 'anon' })}.sig`;
  const { build } = await import(pathToFileURL(path.join(tmp, 'scripts/build.mjs')).href);
  const { generateSeed } = await import(pathToFileURL(path.join(tmp, 'scripts/gen-seed.mjs')).href);

  const hostile = { name: '<script>"x" {{y}}', category: 'salon', color: 'red', branches: Array(20).fill({ name: 'A', city: "O'Hare", rooms: 999, openMin: 1400, closeMin: 0 }) };
  const profiles = [DEFAULT_PROFILE, sanitizeProfile({ ...DEFAULT_PROFILE, category: 'salon' }), sanitizeProfile({ ...DEFAULT_PROFILE, category: 'clinic', name: 'Skin & Co' }), apply('3 branch wellness studio in Bengaluru called Zen & Co.'), sanitizeProfile(hostile), sanitizeProfile({ name: 'आरोग्य' })];
  profiles.forEach((p, i) => {
    const slug = `t${i}`;
    const file = path.join(tmp, 'req.json');
    fs.writeFileSync(file, JSON.stringify({ demo_config: { tenant: buildTenant(p), catalog: buildCatalog(p) } }));
    importDemo(file, slug, tmp);
    const { appConfig } = build({ tenant: slug, outDir: path.join(tmp, 'out' + i), quiet: true });
    assert.equal(appConfig.branches.length, p.branches.length);
    assert.match(generateSeed(slug), /insert into public\.branches/);
    assert.throws(() => importDemo(file, slug, tmp), /already exists/);
  });

  const evil = { tenant: buildTenant(DEFAULT_PROFILE), catalog: buildCatalog(DEFAULT_PROFILE) };
  evil.catalog.branches[0].name = '<img src=x onerror=alert(1)>';
  const file = path.join(tmp, 'evil.json');
  fs.writeFileSync(file, JSON.stringify(evil));
  assert.throws(() => importDemo(file, 'evil', tmp), /Unsafe/);
});

test('walkthrough narration stays within the voice limit and states a believable duration', () => {
  for (const [name, centres, vertical] of [['A', 1, 'spa'], ['W'.repeat(40), 5, 'salon'], ['Aura Wellness', 2, 'clinic'], ['Aura Wellness', 3, 'spa']]) {
    const p = sanitizeProfile({ ...DEFAULT_PROFILE, category: vertical, name, branches: Array(centres).fill(DEFAULT_PROFILE.branches[0]) });
    const stages = buildStages(p.name, buildCatalog(p), vertical);
    assert.equal(stages.length, 6);
    const seconds = estimateSeconds(stages);
    assert.ok(seconds >= 140 && seconds <= 185, `estimate ${seconds}`);
    for (const clip of [introLine(seconds), ...stages.flatMap(s => s.clips)]) assert.ok(clip.length < 350, `${clip.length}: ${clip}`);
    for (const s of stages) assert.ok(readingMs(s) >= 12000 && readingMs(s) <= 15000);
  }
  assert.equal(spokenDuration(128), 'just over two minutes');
  assert.ok(buildStages('X', buildCatalog(DEFAULT_PROFILE), 'clinic').some(s => /twenty eight days/.test(s.clips.join(' '))));
  assert.ok(buildStages('X', buildCatalog(DEFAULT_PROFILE), 'salon').some(s => /chair/.test(s.clips.join(' '))));
  assert.equal(spokenDuration(148), 'just under two and a half minutes');
  assert.equal(spokenDuration(120), 'about two minutes');
});

test('cleaning gap and off-shift therapists block a slot', () => {
  const branch = { id: 'b', rooms: 1, openMin: 600, closeMin: 1260 };
  const list = [{ id: 'x', branch: 'b', room: 1, therapist: 0, start: 600, end: 660 }];
  assert.equal(checkSlot(list, branch, 2, 660, 60).ok, false);
  assert.equal(checkSlot(list, branch, 2, 675, 60).ok, true);
  assert.equal(checkSlot(list, branch, 2, 675, 60, undefined, [0, 1]).ok, false);
});

test('crm-lead: only consented, same-origin visitors create a lead, and only the token holder adds events', async () => {
  const real = globalThis.fetch;
  const calls = [];
  let reply = () => new Response(JSON.stringify([{ id: '11111111-1111-1111-1111-111111111111', session_token: '22222222-2222-2222-2222-222222222222' }]), { status: 201 });
  globalThis.fetch = async (url, init) => { calls.push([String(url), init]); return reply(url); };
  const call = (body, origin = 'https://site.test') => crmLead(new Request('https://site.test/api/crm-lead', { method: 'POST', headers: { origin }, body: JSON.stringify(body) }));
  const lead = { full_name: 'Asha', business_name: 'Lotus', vertical: 'clinic', branch_count: 2, phone: '+91 98765 43210', email: '', city: 'Delhi', consent: true, generated_tenant_json: { a: 1 }, generated_catalog_json: { b: 2 } };
  try {
    delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    assert.equal((await call({ action: 'launch', lead })).status, 503);
    process.env.SUPABASE_URL = 'https://proj.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'svc-key';
    assert.equal((await call({ action: 'launch', lead }, 'https://evil.test')).status, 403);
    assert.equal((await call({ action: 'launch', lead: { ...lead, consent: false } })).status, 400);
    assert.equal((await call({ action: 'launch', lead: { ...lead, phone: '', email: '' } })).status, 400);
    assert.equal(calls.length, 0);
    const ok = await call({ action: 'launch', lead: { ...lead, vertical: 'bogus', branch_count: 9999 } });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { id: '11111111-1111-1111-1111-111111111111', token: '22222222-2222-2222-2222-222222222222' });
    const insert = JSON.parse(calls[0][1].body);
    assert.equal(calls[0][1].headers.authorization, 'Bearer svc-key');
    assert.deepEqual([insert.vertical, insert.branch_count, insert.stage, insert.consent], ['spa', 500, 'demo_started', true]);
    assert.equal(JSON.parse(calls[1][1].body)[0].event_type, 'walkthrough_started');
    // events need the right token
    reply = () => new Response('[]', { status: 200 });
    const id = '11111111-1111-1111-1111-111111111111', token = '33333333-3333-3333-3333-333333333333';
    assert.equal((await call({ action: 'event', id, token, event_type: 'stage_viewed' })).status, 404);
    assert.equal((await call({ action: 'event', id, token, event_type: 'status_changed' })).status, 400);
    assert.equal((await call({ action: 'event', id: 'x', token, event_type: 'stage_viewed' })).status, 400);
  } finally { globalThis.fetch = real; delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY; }
});

test('crm-admin: needs the server-side PIN, validates stages, never lists the session token', async () => {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push([String(url), init]); return new Response(String(url).includes('crm_activities') ? '[]' : JSON.stringify([{ id: '11111111-1111-1111-1111-111111111111', stage: 'new', business_name: 'Lotus' }]), { status: 200 }); };
  const call = body => crmAdmin(new Request('https://site.test/api/crm-admin', { method: 'POST', headers: { origin: 'https://site.test' }, body: JSON.stringify(body) }));
  try {
    process.env.SUPABASE_URL = 'https://proj.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'svc-key';
    delete process.env.CRM_ADMIN_PIN;
    assert.equal((await call({ pin: '', action: 'list' })).status, 503);
    process.env.CRM_ADMIN_PIN = 'short';
    assert.equal((await call({ pin: 'short', action: 'list' })).status, 503);
    process.env.CRM_ADMIN_PIN = 'correct-horse';
    assert.equal((await call({ pin: 'wrong', action: 'list' })).status, 401);
    assert.equal(calls.length, 0);
    assert.equal((await call({ pin: 'correct-horse', action: 'list' })).status, 200);
    assert.ok(calls.every(([u]) => !u.includes('session_token')));
    const id = '11111111-1111-1111-1111-111111111111';
    assert.equal((await call({ pin: 'correct-horse', action: 'update', id, stage: 'hacked' })).status, 400);
    assert.equal((await call({ pin: 'correct-horse', action: 'update', id, stage: 'won' })).status, 200);
    assert.ok(calls.some(([u, i]) => u.endsWith('crm_activities') && /status_changed/.test(i.body)));
  } finally { globalThis.fetch = real; for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'CRM_ADMIN_PIN']) delete process.env[k]; }
});

test('shifts: second-shift staff are late after ten minutes, and a laser cannot be double-booked', () => {
  const branch = { id: 'b', rooms: 3, openMin: 600, closeMin: 1260 };
  assert.equal(shiftStart(5, 6, 600), 900);
  assert.equal(shiftStart(0, 6, 600), 600);
  assert.ok(usualArrival(3, 6, 600) - 600 > LATE_AFTER);
  const list = [{ id: 'l1', branch: 'b', room: 1, therapist: 0, serviceId: 'laser', start: 700, end: 730 }];
  assert.equal(findSlot(list, branch, 3, 700, 30, 'laser').ok, false);
  assert.equal(findSlot(list, branch, 3, 700, 30, 'hydrafacial').ok, true);
});
