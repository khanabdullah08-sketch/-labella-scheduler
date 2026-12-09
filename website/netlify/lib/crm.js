/* Shared by crm-lead.js and crm-admin.js. Server-side only: it holds the Supabase service_role key. */
import { createHash, timingSafeEqual } from 'node:crypto';

export const STAGES = ['new', 'demo_started', 'demo_completed', 'call_booked', 'qualified', 'won', 'lost'];
export const VERTICALS = ['spa', 'salon', 'clinic'];
export const VISITOR_EVENTS = ['stage_viewed', 'sandbox_used', 'handover_requested'];
const MAX_JSON = 90000; // the table rejects 100 kB

export const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** Browsers send Origin on every POST, so other websites cannot use these endpoints. */
export function sameOrigin(request) {
  try { return new URL(request.headers.get('origin')).host === new URL(request.url).host; } catch { return false; }
}

export const clip = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
export const isEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
export const isPhone = v => /^\+?[0-9 -]{8,20}$/.test(v);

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
    phone: isPhone(phone) ? phone : '',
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
  if (!res.ok) throw new Error(`Supabase ${res.status}`);
  return res.status === 204 ? null : res.json();
}

/** Optional alert to Slack, Make, Zapier or similar. Failure never affects the visitor. */
export async function alert(text) {
  const url = process.env.CRM_ALERT_WEBHOOK_URL;
  if (!url) return;
  try { await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(5000) }); }
  catch { /* alerts are best effort */ }
}

export function pinMatches(given) {
  const want = process.env.CRM_ADMIN_PIN || '';
  const a = createHash('sha256').update(String(given ?? '')).digest(), b = createHash('sha256').update(want).digest();
  return timingSafeEqual(a, b);
}
