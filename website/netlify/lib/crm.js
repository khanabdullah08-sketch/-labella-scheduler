/* Shared by crm-lead.js and crm-admin.js. Server-side only: it holds the Supabase service_role key. */
import { createHash, timingSafeEqual } from 'node:crypto';

export const STAGES = ['new', 'demo_started', 'demo_completed', 'call_booked', 'qualified', 'won', 'lost'];
export const VERTICALS = ['spa', 'salon', 'clinic'];
export const VISITOR_EVENTS = ['stage_viewed', 'sandbox_used', 'handover_requested'];
const MAX_JSON = 90000; // the table rejects 100 kB

export const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** Browsers send Origin on every POST, so other websites cannot use these endpoints. */
const hostOf = v => { const t = String(v ?? '').trim().replace(/\/+$/, ''); if (!t) return ''; try { return new URL(/^https?:/i.test(t) ? t : `https://${t}`).host.toLowerCase(); } catch { return ''; } };

/** Hosts a visitor may legitimately call from: the live domain with and without www, the request's own host, and the site / deploy URLs Netlify and the build supply. */
export function allowedHosts(request) {
  const set = new Set(['cognitivesystemsplatform.com', 'www.cognitivesystemsplatform.com']);
  for (const v of [request.url, process.env.VITE_SITE_URL, process.env.URL, process.env.DEPLOY_PRIME_URL, process.env.DEPLOY_URL]) {
    const h = hostOf(v);
    if (h) { set.add(h); set.add(h.startsWith('www.') ? h.slice(4) : `www.${h}`); }
  }
  return set;
}

export function sameOrigin(request) {
  const origin = hostOf(request.headers.get('origin'));
  return !!origin && allowedHosts(request).has(origin);
}

export const clip = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
export const isEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

/** "+91 98999 68817", "09899968817", "91-9899968817" and "9899968817" all become +919899968817. Other countries need a leading + (or 00). Returns '' when it is not a phone number. */
export function normalizePhone(v) {
  let s = String(v ?? '').replace(/[\s().-]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  if (!/^\+?\d+$/.test(s)) return '';
  const plus = s.startsWith('+');
  let n = s.replace(/\D/g, '');
  if (plus && !n.startsWith('91')) return n.length >= 8 && n.length <= 15 ? `+${n}` : '';
  if (n.startsWith('91') && (plus || n.length === 12)) n = n.slice(2);
  if (n.length === 11 && n.startsWith('0')) n = n.slice(1);
  return /^\d{10}$/.test(n) ? `+91${n}` : '';
}
export const isPhone = v => normalizePhone(v) !== '';

/** A JSON object small enough for the table, or null. */
export function smallObject(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  try { return JSON.stringify(v).length <= MAX_JSON ? v : null; } catch { return null; }
}

export function cleanLead(input = {}) {
  const phone = clip(input.phone, 30), email = clip(input.email, 200);
  return {
    full_name: clip(input.full_name, 120),
    business_name: clip(input.business_name, 160),
    vertical: VERTICALS.includes(input.vertical) ? input.vertical : 'spa',
    branch_count: Math.min(500, Math.max(1, Math.round(Number(input.branch_count)) || 1)),
    phone: normalizePhone(phone),
    email: isEmail(email) ? email : '',
    city: clip(input.city, 80),
    source_campaign: clip(input.source_campaign, 120),
    generated_tenant_json: smallObject(input.generated_tenant_json),
    generated_catalog_json: smallObject(input.generated_catalog_json),
  };
}

export const configured = () => !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

/** PostgREST call with the service key. Throws on a non-2xx answer; the message holds only the status. */
export async function db(path, { method = 'GET', body, prefer } = {}) {
  const base = process.env.SUPABASE_URL.replace(/\/$/, ''), key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const res = await fetch(`${base}/rest/v1/${path}`, {
    method,
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(prefer ? { prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    // PostgREST explains itself ({code, message, hint}); the explanation goes to the function log only, never to the visitor
    let why = ''; try { const d = await res.json(); why = [d.code, d.message].filter(Boolean).join(' ').slice(0, 200); } catch { /* no body */ }
    const e = new Error(`Supabase ${res.status}${why ? ` ${why}` : ''}`); e.status = res.status; throw e;
  }
  const text = await res.text(); // "return=minimal" answers 201 with an empty body, which res.json() rejects
  return text ? JSON.parse(text) : null;
}

/** Optional alert to Slack, Make, Zapier or similar. Failure never affects the visitor. */
export async function alert(text) {
  const url = process.env.CRM_ALERT_WEBHOOK_URL;
  if (!url) return;
  try { await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(5000) }); }
  catch { /* alerts are best effort */ }
}

export const MIN_PIN = 12;
export const adminPin = () => String(process.env.CRM_ADMIN_PIN ?? '').trim();

export function pinMatches(given) {
  const want = adminPin();
  const a = createHash('sha256').update(String(given ?? '').trim()).digest(), b = createHash('sha256').update(want).digest();
  return timingSafeEqual(a, b);
}

/* Best-effort brake on PIN guessing: 5 wrong PINs from one address lock that address out for 15 minutes.
   Memory is per server instance, so Netlify's rate limit and the PIN's length are the real defence; this stops the cheap attacks. */
const fails = new Map();
const WINDOW = 15 * 60 * 1000;
export const clientIp = request => request.headers.get('x-nf-client-connection-ip') || String(request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
export const lockedOut = ip => { const f = fails.get(ip); return !!f && f.until > Date.now(); };
export function recordFail(ip) {
  const now = Date.now(), f = fails.get(ip), fresh = f && now - f.first < WINDOW;
  const n = (fresh ? f.n : 0) + 1;
  fails.set(ip, { n, first: fresh ? f.first : now, until: n >= 5 ? now + WINDOW : 0 });
  if (fails.size > 2000) fails.clear();
}
export const clearFails = ip => { fails.delete(ip); };
