import test from 'node:test';
import assert from 'node:assert/strict';
import { anon, asRole, istDay } from './harness.mjs';
import { makeFixture, makeBooker, rejected } from './fixture.mjs';

const { db } = await makeFixture();
const day = await istDay(db, 2);
const sql = `select whatsapp_create_booking('labella', 'cp', $1::date, $2, 'cp03', 60, 'Wa Guest', '9876543210', $3) r`;
const wa = (start, id) => asRole(db, 'service_role', null, async () => (await db.query(sql, [day, start, id])).rows[0].r);
const count = async where => (await db.query(`select count(*)::int n from bookings where ${where}`)).rows[0].n;

test('books with booking_source = whatsapp_ai; a re-delivered message does not book twice', async () => {
  const first = await wa(720, 'wamid.A');
  assert.equal(first.status, 'ok');
  assert.equal((await wa(720, 'wamid.A')).ref, first.ref);
  assert.equal(await count(`booking_source = 'whatsapp_ai' and kind = 'booking'`), 1);
});

test('website bookings keep the default booking_source', async () => {
  assert.equal((await makeBooker(db, day)('cp', 'cp03', 60, 900)).status, 'ok');
  assert.equal(await count(`booking_source = 'console'`), 1);
});

test('therapist capacity: one therapist = one guest at a time, and a refusal leaves no hold', async () => {
  await db.exec(`insert into therapists (tenant_id, branch_id, loc_id, name)
    select b.tenant_id, b.id, b.code, 'Asha' from branches b join tenants t on t.id = b.tenant_id where t.slug = 'labella' and b.code = 'cp'`);
  assert.equal((await wa(720, 'wamid.B')).status, 'no_therapist');
  assert.equal(await count(`kind = 'hold'`), 0);
  assert.equal((await wa(1020, 'wamid.C')).status, 'ok');
});

test('closed hours are refused, and website visitors cannot call the function', async () => {
  assert.equal((await wa(0, 'wamid.D')).status, 'closed');
  assert.match(await rejected(anon(db, () => db.query(sql, [day, 780, 'wamid.E']))), /permission denied/);
});
