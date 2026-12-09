/* Founder CRM. POST /api/crm-admin { pin, action: 'list' | 'get' | 'update', ... }
   The PIN lives only in the CRM_ADMIN_PIN environment variable on the server. Never put it in a VITE_ variable:
   that would publish it inside the website's JavaScript. */
import { MIN_PIN, STAGES, adminPin, alert, clearFails, clientIp, clip, configured, db, json, lockedOut, pinMatches, recordFail, sameOrigin } from '../lib/crm.js';

const UUID = /^[0-9a-f-]{36}$/i;
const LIST = 'id,created_at,updated_at,full_name,business_name,vertical,branch_count,phone,email,city,stage,source_campaign,notes';

export default async function crmAdmin(request) {
  if (request.method !== 'POST') return json(405, { error: 'POST only' });
  if (!sameOrigin(request)) return json(403, { error: 'Wrong origin' });
  if (adminPin().length < MIN_PIN || !configured()) return json(503, { error: `The CRM is not configured. Set CRM_ADMIN_PIN (${MIN_PIN}+ characters), SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.` });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: 'Invalid JSON' }); }
  const ip = clientIp(request);
  if (lockedOut(ip)) return json(429, { error: 'Too many wrong PINs. Try again in 15 minutes.' });
  if (!pinMatches(body.pin)) { recordFail(ip); await new Promise(r => setTimeout(r, 400)); return json(401, { error: 'Wrong PIN' }); }
  clearFails(ip);

  try {
    if (body.action === 'list') {
      const [leads, calls] = await Promise.all([
        db(`crm_leads?select=${LIST}&order=created_at.desc&limit=500`),
        db('crm_activities?select=lead_id&event_type=eq.handover_requested&limit=1000'),
      ]);
      const asked = new Set(calls.map(c => c.lead_id));
      return json(200, { leads: leads.map(l => ({ ...l, call_requested: asked.has(l.id) })) });
    }
    if (!UUID.test(body.id ?? '')) return json(400, { error: 'Bad id' });
    if (body.action === 'get') {
      const [leads, activities] = await Promise.all([
        db(`crm_leads?id=eq.${body.id}&select=${LIST},consent,generated_tenant_json,generated_catalog_json`),
        db(`crm_activities?lead_id=eq.${body.id}&select=id,created_at,event_type,metadata&order=created_at.desc&limit=60`),
      ]);
      return leads[0] ? json(200, { lead: leads[0], activities }) : json(404, { error: 'No such lead' });
    }
    if (body.action === 'update') {
      const patch = {};
      if (body.stage !== undefined) { if (!STAGES.includes(body.stage)) return json(400, { error: 'Unknown stage' }); patch.stage = body.stage; }
      if (body.notes !== undefined) patch.notes = clip(body.notes, 4000);
      if (!Object.keys(patch).length) return json(400, { error: 'Nothing to update' });
      const [before] = await db(`crm_leads?id=eq.${body.id}&select=stage,business_name`);
      if (!before) return json(404, { error: 'No such lead' });
      const [lead] = await db(`crm_leads?id=eq.${body.id}&select=${LIST}`, { method: 'PATCH', body: patch, prefer: 'return=representation' });
      if (patch.stage && patch.stage !== before.stage) {
        await db('crm_activities', { method: 'POST', prefer: 'return=minimal', body: { lead_id: body.id, event_type: 'status_changed', metadata: { from: before.stage, to: patch.stage } } });
        if (patch.stage === 'won') await alert(`Won: ${before.business_name}`);
      }
      return json(200, { lead });
    }
    return json(400, { error: 'Unknown action' });
  } catch (e) {
    console.error('crm-admin failed', e.message);
    return json(502, { error: 'CRM unavailable' });
  }
}

export const config = {
  path: '/api/crm-admin',
  rateLimit: { windowLimit: 12, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
