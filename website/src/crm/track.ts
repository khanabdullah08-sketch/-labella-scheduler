/* Browser side of the CRM: one lead per visitor session, created when the demo is launched.
   Talks only to /api/crm-lead (no keys here). If the CRM is not set up, falls back to the older webhook/Supabase path. */
import { CONNECTED, deliver } from '../demo/deliver.ts';

const KEY = 'cs-lead';
interface Session { id: string; token: string }
const session = (): Session | null => { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { return null; } };

let lastError = '';
/** The server's own message for the most recent failed request, so a form can show it. */
export const crmError = () => lastError;

async function post(body: object): Promise<{ status: number; data: { id?: string; token?: string; error?: string } }> {
  lastError = '';
  try {
    const res = await fetch('/api/crm-lead', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), keepalive: true, signal: AbortSignal.timeout(10000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) lastError = data.error ? `${data.error} (${res.status})` : `The server answered ${res.status}.`;
    return { status: res.status, data };
  } catch (e) { lastError = e instanceof Error && e.name === 'TimeoutError' ? 'The request timed out.' : 'Could not reach the server. Check your connection.'; return { status: 0, data: {} }; }
}

export interface CrmLead {
  full_name: string; business_name: string; vertical: string; branch_count: number; phone: string; email: string; city: string;
  source_campaign: string; consent: boolean; generated_tenant_json: object; generated_catalog_json: object;
}
export type Outcome = 'sent' | 'failed' | 'unconfigured';

/** The source of this visit: a utm_campaign, else the page it began on. Set once per session. */
export const sourceCampaign = () => sessionStorage.getItem('cs-source') || 'direct';

/** Create the lead. `legacy` is the older flat request body, used only when the CRM function is not set up. */
export async function startLead(lead: CrmLead, legacy: object, handover = false, note = ''): Promise<Outcome> {
  const r = await post({ action: 'launch', lead, handover, note });
  if (r.status === 200 && r.data.id && r.data.token) { sessionStorage.setItem(KEY, JSON.stringify({ id: r.data.id, token: r.data.token })); return 'sent'; }
  if (r.status === 503 || r.status === 404 || r.status === 0) {
    if (!CONNECTED) return 'unconfigured';
    try { await deliver(legacy); return 'sent'; } catch { return 'failed'; }
  }
  return 'failed';
}

/** Fire and forget: progress through the tour. Does nothing without a lead. */
export function track(event_type: 'stage_viewed' | 'sandbox_used', metadata: object = {}, completed = false) {
  const s = session();
  if (s) void post({ action: 'event', ...s, event_type, metadata, completed });
}

/** A visitor asked for a call. Updates their lead, or creates one if they skipped the form. */
export async function requestCall(lead: CrmLead, legacy: object, note: string): Promise<Outcome> {
  const s = session();
  if (s) {
    const r = await post({ action: 'event', ...s, event_type: 'handover_requested', metadata: { note }, contact: { full_name: lead.full_name, phone: lead.phone, email: lead.email } });
    if (r.status === 200) return 'sent';
    if (r.status !== 404) return r.status === 503 ? (CONNECTED ? deliverLegacy(legacy) : 'unconfigured') : 'failed';
  }
  return startLead(lead, legacy, true, note);
}
async function deliverLegacy(body: object): Promise<Outcome> { try { await deliver(body); return 'sent'; } catch { return 'failed'; } }

/** The /contact form: creates a lead at "call_booked". Falls back to the older webhook/Supabase path when the CRM is not set up. */
export async function submitContact(lead: CrmLead & { notes: string; category: string }, legacy: object): Promise<Outcome> {
  const r = await post({ action: 'contact', lead });
  if (r.status === 200) return 'sent';
  if (r.status === 503 || r.status === 404 || r.status === 0) return CONNECTED ? deliverLegacy(legacy) : 'unconfigured';
  return 'failed';
}
