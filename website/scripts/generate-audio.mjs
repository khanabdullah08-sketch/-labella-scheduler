#!/usr/bin/env node
// One-time recording of every walkthrough line with ElevenLabs, into public/audio/<id>.mp3.
//   npm run generate-audio            records only the files that are missing
//   npm run generate-audio -- --force records everything again
//   npm run generate-audio -- --only=welcome,ch10-a  records just those clips (use after editing their text)
// It also writes src/tour/durations.json, so the walkthrough paces itself to the real audio length.
// Commit the .mp3 files afterwards: the site then plays them for free, with no API key on the server.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// the manifest is TypeScript: older Node 22 releases need a flag to read it
if (!process.features.typescript && !process.execArgv.includes('--experimental-strip-types')) {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
const { NARRATION, MAX_CLIP_CHARS } = await import(pathToFileURL(path.join(root, 'src/tour/narrationManifest.ts')).href);

function envFile() {
  const f = path.join(root, '.env');
  if (!fs.existsSync(f)) return {};
  return Object.fromEntries(fs.readFileSync(f, 'utf8').split('\n').map(l => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)).filter(Boolean).map(m => [m[1], m[2].replace(/^["']|["']$/g, '')]));
}
const file = envFile();
const key = process.env.ELEVENLABS_API_KEY || file.ELEVENLABS_API_KEY;
const voice = process.env.ELEVENLABS_VOICE_ID || file.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb'; // George
const force = process.argv.includes('--force');
const only = (process.argv.find(a => a.startsWith('--only=')) ?? '').slice(7).split(',').filter(Boolean);
const out = path.join(root, 'public', 'audio');

const tooLong = NARRATION.filter(c => c.text.length > MAX_CLIP_CHARS);
if (tooLong.length) { console.error('Too long:', tooLong.map(c => `${c.id} (${c.text.length})`).join(', ')); process.exit(1); }
fs.mkdirSync(out, { recursive: true });

// 128 kbps constant-bitrate MP3: 16,000 bytes per second
function writeDurations() {
  const d = {};
  for (const c of NARRATION) { const f = path.join(out, `${c.id}.mp3`); if (fs.existsSync(f)) d[c.id] = Math.round(fs.statSync(f).size / 1600) / 10; }
  fs.writeFileSync(path.join(root, 'src/tour/durations.json'), JSON.stringify(d, null, 1) + '\n');
  console.log(`Wrote src/tour/durations.json (${Object.keys(d).length} clips).`);
}
const unknown = only.filter(id => !NARRATION.some(c => c.id === id));
if (unknown.length) { console.error('Unknown clip id:', unknown.join(', ')); process.exit(1); }
const todo = NARRATION.filter(c => only.length ? only.includes(c.id) : force || !fs.existsSync(path.join(out, `${c.id}.mp3`)));
const chars = todo.reduce((n, c) => n + c.text.length, 0);
console.log(`${NARRATION.length} lines in the manifest, ${NARRATION.length - todo.length} already recorded, ${todo.length} to record (${chars} characters).`);
if (!todo.length) { writeDurations(); process.exit(0); }
if (!key) { console.error('Set ELEVENLABS_API_KEY in your environment or in website/.env, then run this again.'); process.exit(1); }

let used = 0, failed = 0;
for (const [i, c] of todo.entries()) {
  process.stdout.write(`[${i + 1}/${todo.length}] ${c.id} (${c.text.length} chars) ... `);
  try {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({ text: c.text, model_id: 'eleven_turbo_v2_5', voice_settings: { stability: 0.7, similarity_boost: 0.75, style: 0.15, use_speaker_boost: true } }),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length < 1000) throw new Error('answer too small to be audio');
    fs.writeFileSync(path.join(out, `${c.id}.mp3`), bytes);
    used += c.text.length;
    console.log(`saved ${(bytes.length / 1024).toFixed(0)} KB`);
  } catch (e) { failed++; console.log(`FAILED (${e.message})`); }
}
writeDurations();
console.log(`\nDone: ${todo.length - failed} recorded, ${failed} failed, ${used} characters used.`);
if (failed) { console.log('Run the command again: it records only what is still missing.'); process.exit(1); }
console.log('Next: git add public/audio && git commit, then deploy. The site now plays these files and uses no API credits.');
