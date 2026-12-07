import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  handler, handleMessage, loadTenant, resolveTenant, takesBookings, mapsUrl, formatLocation, menuReply,
  textMessages, parseBooking, mergeExtraction, llmExtract, mergeCatalog
} from '../netlify/functions/whatsapp-concierge.js';

const lb = loadTenant('labella');
const th = loadTenant('thalasso');
const now = { date: '2026-12-07', min: 600 };               // Monday 10:00
const body = msgs => msgs.map(m => m.text?.body ?? m.interactive.body.text).join('\n');
const booked = [];
const ctx = (t, extra = {}) => ({
  ...t, now, from: '919876543210', messageId: 'wamid.1', extract: null,
  book: async args => { booked.push(args); return { status: 'ok', ref: 'LB-123456', price: 2500 }; }, ...extra
});

test('Google Maps: explicit link wins, otherwise a search link from name + address', () => {
  assert.equal(mapsUrl({ name: 'A', address: 'B', googleMapsUrl: 'https://maps.app.goo.gl/x' }), 'https://maps.app.goo.gl/x');
  assert.equal(mapsUrl({ name: 'Spa & Co', address: '1, Main Rd #2' }),
    'https://www.google.com/maps/search/?api=1&query=Spa%20%26%20Co%201%2C%20Main%20Rd%20%232');
});

test('several branches with different menus: every location listed, buttons when 3 or fewer', () => {
  const replies = menuReply(lb.catalog);
  const all = body(replies);
  for (const b of lb.catalog.branches) assert.ok(all.includes(formatLocation(b)));
  assert.deepEqual(replies.at(-1).interactive.action.buttons.map(b => b.reply.id), ['menu:def', 'menu:cp']);
  const four = menuReply(th.catalog);                        // Thalasso has 4 branches
  assert.ok(four.every(m => m.type === 'text'));
  for (const b of th.catalog.branches) assert.ok(body(four).includes(mapsUrl(b)));
});

test('chosen branch (button or name): menu with durations, rupee prices, map link and booking prompt', async () => {
  for (const message of [{ buttonId: 'menu:def' }, { text: 'prices at Defence Colony' }]) {
    const all = body(await handleMessage(message, ctx(lb)));
    assert.match(all, /Swedish Massage: 60 min ₹2,500, 90 min ₹4,299/);
    assert.ok(all.includes(mapsUrl(lb.catalog.branches[0])));
    assert.match(all, /Branch \| Guest Name \| Therapy \| Duration \| Date & Time/);
  }
});

test('identical menus are shown once for all branches', () => {
  const same = { menus: { m: lb.catalog.menus.def }, branches: lb.catalog.branches.map(b => ({ ...b, menu: 'm' })) };
  const all = body(menuReply(same));
  assert.match(all, /same at every branch/);
  assert.equal(all.match(/Moroccan Bath/g).length, 1);
});

test('long menus are split under the WhatsApp limit without losing lines', () => {
  const long = Array.from({ length: 300 }, (_, i) => 'line ' + i + ' ' + 'x'.repeat(30)).join('\n');
  const parts = textMessages(long);
  assert.ok(parts.length > 1 && parts.every(p => p.text.body.length <= 4000));
  assert.equal(parts.map(p => p.text.body).join('\n'), long);
});

test('parser: the one-line format', () => {
  assert.deepEqual(parseBooking('Defence Colony | Rahul | Swedish Massage | 60 min | Today 5:00 PM', lb.catalog, now.date),
    { branchId: 'def', durationMin: 60, date: '2026-12-07', startMin: 1020, guestName: 'Rahul', therapyName: 'Swedish Massage', therapyId: 'df07' });
  const t = parseBooking('Vasant Vihar | Rahul | Swedish Massage | 1 hr | 12 Dec 17:30', th.catalog, now.date);
  assert.equal(t.branchId, 'vv');
  assert.equal(t.therapyName, 'A Balanced Affair (Swedish)');
  assert.deepEqual([t.durationMin, t.date, t.startMin], [60, '2026-12-12', 1050]);
});

test('parser: free text, and an ambiguous therapy is not guessed', () => {
  const d = parseBooking('Hi, my name is Priya and I want to book a deep tissue at Connaught Place tomorrow 6pm', lb.catalog, now.date);
  assert.deepEqual([d.branchId, d.guestName, d.date, d.startMin], ['cp', 'Priya', '2026-12-08', 1080]);
  const amb = parseBooking('Defence Colony | Sam | Couples | 60 min | Today 5pm', lb.catalog, now.date);
  assert.equal(amb.therapyName, undefined);
  assert.ok(amb.therapyOptions.length > 1);
});

test('a complete request books and returns the receipt', async () => {
  booked.length = 0;
  const all = body(await handleMessage({ text: 'Defence Colony | Rahul | Swedish Massage | 60 min | Today 5:00 PM' }, ctx(lb)));
  assert.deepEqual(booked[0], {
    p_tenant: 'labella', p_branch: 'def', p_date: '2026-12-07', p_start: 1020, p_service: 'df07',
    p_duration: 60, p_name: 'Rahul', p_phone: '9876543210', p_message_id: 'wamid.1'
  });
  for (const s of ['LB-123456', 'Defence Colony', mapsUrl(lb.catalog.branches[0]), 'Rahul', 'Swedish Massage', '60 min', '5:00 PM'])
    assert.ok(all.includes(s), s);
});

test('no branch: asks first, and the tapped button completes the booking', async () => {
  booked.length = 0;
  const replies = await handleMessage({ text: 'Rahul | Swedish Massage | 60 min | Today 5:00 PM' }, ctx(lb));
  assert.equal(booked.length, 0);
  assert.match(body(replies), /Which branch/);
  const def = replies.at(-1).interactive.action.buttons[0].reply.id;
  await handleMessage({ buttonId: def }, ctx(lb));
  assert.deepEqual([booked[0].p_branch, booked[0].p_service, booked[0].p_name, booked[0].p_start], ['def', 'df07', 'Rahul', 1020]);
});

test('closed, too soon, off-slot, missing details and database refusals never claim a booking', async () => {
  booked.length = 0;
  const say = async (line, extra) => body(await handleMessage({ text: line }, ctx(lb, extra)));
  const line = time => `Defence Colony | Rahul | Swedish Massage | 60 min | ${time}`;
  assert.match(await say(line('Today 11:00 PM')), /open 11:00 AM to 11:00 PM/);
  assert.match(await say(line('Today 11:00 AM'), { now: { date: now.date, min: 700 } }), /too soon/);
  assert.match(await say(line('Today 5:10 PM')), /5:00 PM or 5:30 PM/);
  assert.match(await say('Defence Colony | Rahul | Swedish Massage | Today'), /duration.*time/s);
  assert.equal(booked.length, 0);
  assert.match(await say(line('Today 5pm'), { book: async () => ({ status: 'no_therapist' }) }), /no therapist/);
  assert.match(await say(line('Today 5pm'), { book: null }), /can't confirm bookings on WhatsApp/);
});

test('LLM values are checked against the catalog; a failing LLM falls back to the parser', async () => {
  const merged = mergeExtraction({}, { branchId: 'nope', therapyId: 'zzz', date: 'soon', time: '25:00', durationMin: -1, guestName: 'Al|ex' }, lb.catalog);
  assert.deepEqual(merged, { guestName: 'Al ex' });
  const llm = { branchId: 'def', guestName: 'Asha', therapyId: 'df07', durationMin: 60, date: '2026-12-08', time: '17:00' };
  booked.length = 0;
  await handleMessage({ text: 'can I book that relaxing one' }, ctx(lb, { extract: async () => llm }));
  assert.deepEqual([booked[0].p_service, booked[0].p_start, booked[0].p_name], ['df07', 1020, 'Asha']);
  const fallback = await handleMessage({ text: 'book Defence Colony' }, ctx(lb, { extract: async () => { throw new Error('down'); } }));
  assert.match(body(fallback), /Almost there/);
});

test('LLM request: Anthropic when its key is set, none without a key', async () => {
  let sent;
  const fetchFn = async (url, init) => {
    sent = { url, body: JSON.parse(init.body) };
    return { ok: true, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"branchId":"def"}' }] }) };
  };
  assert.deepEqual(await llmExtract('hi', lb.catalog, now.date, { ANTHROPIC_API_KEY: 'test' }, fetchFn), { branchId: 'def' });
  assert.equal(sent.body.model, 'claude-haiku-5-5');
  assert.equal(await llmExtract('hi', lb.catalog, now.date, {}, fetchFn), null);
});

test('tenant mapping, v2-only booking, live catalog keeps the file map link', () => {
  assert.equal(resolveTenant('1', { WHATSAPP_TENANTS: '{"1":"labella"}' }), 'labella');
  assert.equal(resolveTenant('2', { WHATSAPP_PHONE_NUMBER_ID: '2', TENANT: 'thalasso' }), 'thalasso');
  assert.equal(resolveTenant('3', { WHATSAPP_PHONE_NUMBER_ID: '2', TENANT: 'thalasso' }), null);
  assert.equal(takesBookings(lb.tenant, {}), true);
  assert.equal(takesBookings(th.tenant, {}), false);
  const file = { branches: [{ id: 'a', googleMapsUrl: 'https://m/a' }], menus: {} };
  assert.equal(mergeCatalog(file, { branches: [{ id: 'a' }], menus: { x: [] } }).branches[0].googleMapsUrl, 'https://m/a');
  assert.equal(mergeCatalog(file, null), file);
});

test('webhook: verification challenge and signature check', async () => {
  process.env.WHATSAPP_VERIFY_TOKEN = 'test-verify';
  process.env.WHATSAPP_APP_SECRET = 'test-secret';
  const get = token => handler({ httpMethod: 'GET', queryStringParameters: { 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '42' } });
  assert.deepEqual(await get('test-verify'), { statusCode: 200, body: '42' });
  assert.equal((await get('wrong')).statusCode, 403);
  const payload = JSON.stringify({ entry: [] });
  const post = sig => handler({ httpMethod: 'POST', body: payload, headers: { 'x-hub-signature-256': sig } });
  assert.equal((await post('sha256=bad')).statusCode, 401);
  assert.equal((await post('sha256=' + crypto.createHmac('sha256', 'test-secret').update(payload).digest('hex'))).statusCode, 200);
});
