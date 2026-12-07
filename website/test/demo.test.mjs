import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCatalog, buildTenant, sanitizeProfile, DEFAULT_PROFILE } from '../src/demo/tenant.ts';
import { parseCommand } from '../src/jarvis/parser.ts';
import { checkSlot, sampleDay } from '../src/demo/schedule.ts';
import { pickVoice } from '../src/jarvis/pickVoice.ts';
import jarvisSpeak from '../netlify/functions/jarvis-speak.js';
import { importDemo } from '../scripts/import-demo.mjs';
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
  for (const category of ['spa', 'salon', 'wellness']) {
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
  const profiles = [DEFAULT_PROFILE, apply('3 branch wellness studio in Bengaluru called Zen & Co.'), sanitizeProfile(hostile), sanitizeProfile({ name: 'आरोग्य' })];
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
  for (const [name, centres] of [['A', 1], ['W'.repeat(40), 5], ['Aura Wellness', 2]]) {
    const p = sanitizeProfile({ ...DEFAULT_PROFILE, name, branches: Array(centres).fill(DEFAULT_PROFILE.branches[0]) });
    const stages = buildStages(p.name, buildCatalog(p));
    assert.equal(stages.length, 6);
    const seconds = estimateSeconds(stages);
    assert.ok(seconds > 100 && seconds < 170, `estimate ${seconds}`);
    for (const clip of [introLine(seconds), ...stages.flatMap(s => s.clips)]) assert.ok(clip.length < 350, `${clip.length}: ${clip}`);
    for (const s of stages) assert.ok(readingMs(s) >= 12000 && readingMs(s) <= 15000);
  }
  assert.equal(spokenDuration(128), 'just over two minutes');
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
