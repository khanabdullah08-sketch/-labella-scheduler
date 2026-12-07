#!/usr/bin/env node
// Turn a visitor's demo into tenants/<slug>/.
//   node scripts/import-demo.mjs <demo-request.json | folder with tenant.json + catalog.json> [slug]
// The input came from a public form, so it is checked before anything is written. Never overwrites.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// plain 16x16 square in the client's colour, so no other client's icon is ever reused
function favicon(hex) {
  const rgb = /^#[0-9a-f]{6}$/i.test(hex) ? [5, 3, 1].map(i => parseInt(hex.slice(i, i + 2), 16)) : [25, 15, 11];
  const head = Buffer.alloc(62); // ICONDIR + entry + BITMAPINFOHEADER
  head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4);
  head[6] = 16; head[7] = 16; head.writeUInt16LE(1, 10); head.writeUInt16LE(32, 12);
  head.writeUInt32LE(40 + 1024 + 64, 14); head.writeUInt32LE(22, 18);
  head.writeUInt32LE(40, 22); head.writeInt32LE(16, 26); head.writeInt32LE(32, 30); head.writeUInt16LE(1, 34); head.writeUInt16LE(32, 36);
  return Buffer.concat([head, Buffer.from(Array.from({ length: 256 }, () => [...rgb, 255]).flat()), Buffer.alloc(64)]);
}

export function importDemo(input, slugArg, root = repo) {
  const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
  let data;
  if (fs.statSync(input).isDirectory()) data = { tenant: read(path.join(input, 'tenant.json')), catalog: read(path.join(input, 'catalog.json')) };
  else {
    const j = read(input);
    data = j.demo_config ?? j;
  }
  const { tenant, catalog } = data ?? {};
  if (!tenant?.brand || !Array.isArray(catalog?.branches) || !catalog.menus) throw new Error('No demo configuration found in that input.');

  // client pages print these values into HTML and script, so markup characters are refused
  const check = (v, where) => {
    if (typeof v === 'string' && where !== 'tenant.locale.phonePattern' && /[<>"'`\\]|\{\{/.test(v)) throw new Error(`Unsafe characters in ${where}`);
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { check(k, where); check(x, `${where}.${k}`); }
  };
  check(tenant, 'tenant');
  check(catalog, 'catalog');
  for (const p of Object.values(tenant.colors ?? {})) for (const c of Object.values(p)) if (!/^#[0-9a-f]{6}$/i.test(c)) throw new Error('Colours must be #rrggbb');
  if (tenant.locale?.phonePattern !== '[6-9]\\d{9}') throw new Error('Unexpected phone pattern; edit it by hand after import.');

  const slug = slugArg || tenant.slug;
  if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(slug)) throw new Error(`Invalid slug "${slug}"`);
  const dir = path.join(root, 'tenants', slug);
  if (fs.existsSync(dir)) throw new Error(`tenants/${slug}/ already exists; pass a different slug.`);
  const { supabase: _never, ...clean } = tenant; // credentials come from Netlify env vars only
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'tenant.json'), JSON.stringify({ ...clean, slug }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'favicon.ico'), favicon(tenant.brand.themeColor));
  return dir;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (!process.argv[2]) throw new Error('Usage: node scripts/import-demo.mjs <demo-request.json | folder> [slug]');
    // npm run changes into website/, so resolve the input from where the command was typed
    const dir = importDemo(path.resolve(process.env.INIT_CWD || '.', process.argv[2]), process.argv[3]);
    console.log(`Created ${path.relative(repo, dir)}/\nBefore going live: replace the plain placeholder favicon.ico, branch phone numbers and addresses, and check prices.`);
  } catch (e) { console.error(e.message); process.exit(1); }
}
