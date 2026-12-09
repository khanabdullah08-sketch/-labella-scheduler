import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhone, isPhone, sameOrigin, pinMatches, adminPin, cleanLead } from '../netlify/lib/crm.js';

const req = (origin, url = 'https://cognitivesystemsplatform.com/api/crm-lead') => new Request(url, { method: 'POST', headers: origin ? { origin } : {} });

test('phones are normalised, +91 never blocks a visitor', () => {
  for (const v of ['+91 9899968817', '+91 98999 68817', '91-9899968817', '09899968817', '9899968817', '+91 (98999) 68817', '0091 9899968817'])
    assert.equal(normalizePhone(v), '+919899968817', v);
  assert.equal(normalizePhone('+44 7700 900123'), '+447700900123');
  for (const v of ['', '+91', '+91 12345', 'abc', '12345', '+91 98999 68817 x']) assert.equal(isPhone(v), false, v);
});

test('cleanLead stores the normalised phone', () => {
  assert.equal(cleanLead({ phone: '+91 9899968817' }).phone, '+919899968817');
  assert.equal(cleanLead({ phone: 'nope' }).phone, '');
});

test('origin: live domain, www, VITE_SITE_URL and Netlify URLs are accepted; others are not', () => {
  assert.equal(sameOrigin(req('https://cognitivesystemsplatform.com')), true);
  assert.equal(sameOrigin(req('https://www.cognitivesystemsplatform.com')), true);
  assert.equal(sameOrigin(req('https://evil.example')), false);
  assert.equal(sameOrigin(req(null)), false);
  assert.equal(sameOrigin(req('not a url')), false);
  process.env.VITE_SITE_URL = 'https://staging.example.org/';
  process.env.DEPLOY_PRIME_URL = 'https://deploy-preview-3--site.netlify.app/';
  assert.equal(sameOrigin(req('https://staging.example.org')), true);
  assert.equal(sameOrigin(req('https://deploy-preview-3--site.netlify.app')), true);
  delete process.env.VITE_SITE_URL; delete process.env.DEPLOY_PRIME_URL;
});

test('PIN: whitespace is trimmed on both sides', () => {
  process.env.CRM_ADMIN_PIN = ' 144343\n';
  assert.equal(adminPin(), '144343');
  assert.equal(pinMatches('144343'), true);
  assert.equal(pinMatches(' 144343 '), true);
  assert.equal(pinMatches('144344'), false);
  assert.equal(pinMatches(undefined), false);
  delete process.env.CRM_ADMIN_PIN;
});

test('db() accepts an empty 201 body (Prefer: return=minimal)', async () => {
  const { db } = await import('../netlify/lib/crm.js');
  process.env.SUPABASE_URL = 'https://x.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 201 });
  try { assert.equal(await db('crm_activities', { method: 'POST', body: {}, prefer: 'return=minimal' }), null); } finally { globalThis.fetch = real; }
  globalThis.fetch = async () => new Response('[{"id":"a"}]', { status: 201 });
  try { assert.deepEqual(await db('crm_leads', { method: 'POST', body: {} }), [{ id: 'a' }]); } finally { globalThis.fetch = real; }
});

test('PIN guessing locks an address out after 5 misses; a right PIN clears it', async () => {
  const { lockedOut, recordFail, clearFails, MIN_PIN } = await import('../netlify/lib/crm.js');
  assert.ok(MIN_PIN >= 12);
  for (let i = 0; i < 4; i++) recordFail('1.2.3.4');
  assert.equal(lockedOut('1.2.3.4'), false);
  recordFail('1.2.3.4');
  assert.equal(lockedOut('1.2.3.4'), true);
  assert.equal(lockedOut('5.6.7.8'), false);
  clearFails('1.2.3.4');
  assert.equal(lockedOut('1.2.3.4'), false);
});
