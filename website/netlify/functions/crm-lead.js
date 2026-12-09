/* Visitor-facing lead capture. POST /api/crm-lead
   { action: 'launch', lead: {...}, handover?: true }                       -> { id, token }
   { action: 'contact', lead: {...} }                                      -> { ok: true }  (the /contact form: stage call_booked + handover_requested)
   { action: 'event', id, token, event_type, metadata?, completed?, contact? } -> { ok: true }
   Visitors can only create their own lead and add events to it with the token they were given;
   they cannot read anything back. Without Supabase variables it answers 503 and the site falls back to its webhook. */
import { VISITOR_EVENTS, alert, cleanLead, clip, configured, db, isEmail, isPhone, json, sameOrigin, smallObject } from '../lib/crm.js';

const UUID = /^[0-9a-f-]{36}$/i;

export default async function crmLead(request) {
  if (request.method !== 'POST') return json(405, { error: 'POST only' });
  if (!sameOrigin(request)) return json(403, { error: 'Wrong origin' });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: 'Invalid JSON' }); }
  if (!configured()) return json(503, { error: 'CRM is not configured' });

  try {
    if (body.action === 'launch') {
      const lead = cleanLead(body.lead);
      if (body.lead?.consent !== true) return json(400, { error: 'Consent is required' });
      if (!lead.full_name || !lead.business_name) return json(400, { error: 'Please enter your name and business name.' });
      if (!(lead.phone || lead.email)) return json(400, { error: 'Please enter a valid phone number or email address.' });
      const [row] = await db('crm_leads?select=id,session_token', { method: 'POST', prefer: 'return=representation', body: { ...lead, consent: true, stage: 'demo_started' } });
      const acts = [{ lead_id: row.id, event_type: 'walkthrough_started', metadata: { vertical: lead.vertical, branches: lead.branch_count } }];
      if (body.handover) acts.push({ lead_id: row.id, event_type: 'handover_requested', metadata: { note: clip(body.note, 300) } });
      await db('crm_activities', { method: 'POST', body: acts, prefer: 'return=minimal' });
      await alert(`${body.handover ? 'Call requested' : 'New demo lead'}: ${lead.business_name} (${lead.vertical}, ${lead.branch_count} ${lead.branch_count === 1 ? 'branch' : 'branches'}) · ${lead.full_name} · ${lead.phone || lead.email}`);
      return json(200, { id: row.id, token: row.session_token });
    }

    if (body.action === 'contact') {
      // the /contact form: a visitor who asked for a demo call, so the lead starts at call_booked
      const lead = cleanLead(body.lead);
      if (body.lead?.consent !== true) return json(400, { error: 'Consent is required' });
      if (!lead.full_name || !lead.business_name) return json(400, { error: 'Please enter your name and business name.' });
      if (!lead.phone) return json(400, { error: 'Please enter a valid phone number, for example +91 98765 43210 (other countries start with + and the country code).' });
      if (!lead.email) return json(400, { error: 'Please enter a valid email address.' });
      // a double click, a retry or a bot repeating itself: the same email within ten minutes is already ours
      const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const [dup] = await db(`crm_leads?select=id&stage=eq.call_booked&email=eq.${encodeURIComponent(lead.email)}&created_at=gte.${encodeURIComponent(since)}&limit=1`);
      if (dup) return json(200, { ok: true });
      const notes = clip(body.lead?.notes, 2000);
      const [row] = await db('crm_leads?select=id', { method: 'POST', prefer: 'return=representation', body: { ...lead, notes, consent: true, stage: 'call_booked' } });
      await db('crm_activities', { method: 'POST', prefer: 'return=minimal', body: { lead_id: row.id, event_type: 'handover_requested', metadata: { via: 'contact_form', category: clip(body.lead?.category, 60), note: notes.slice(0, 300) } } });
      await alert(`Demo requested (contact form): ${lead.business_name} (${lead.vertical}, ${lead.branch_count} ${lead.branch_count === 1 ? 'branch' : 'branches'}) · ${lead.full_name} · ${lead.phone} · ${lead.email}`);
      return json(200, { ok: true });
    }

    if (body.action === 'event') {
      if (!UUID.test(body.id ?? '') || !UUID.test(body.token ?? '')) return json(400, { error: 'Bad session' });
      if (!VISITOR_EVENTS.includes(body.event_type)) return json(400, { error: 'Unknown event' });
      const [lead] = await db(`crm_leads?id=eq.${body.id}&session_token=eq.${body.token}&select=id,stage,business_name,vertical`);
      if (!lead) return json(404, { error: 'Unknown session' });

      const patch = {};
      if (body.completed === true && ['new', 'demo_started'].includes(lead.stage)) patch.stage = 'demo_completed';
      if (body.event_type === 'handover_requested') {
        const c = body.contact ?? {}, phone = clip(c.phone, 30), email = clip(c.email, 200), name = clip(c.full_name, 120);
        if (name) patch.full_name = name;
        if (isPhone(phone)) patch.phone = phone;
        if (isEmail(email)) patch.email = email;
        if (['new', 'demo_started'].includes(lead.stage)) patch.stage = 'demo_completed';
      }
      if (Object.keys(patch).length) await db(`crm_leads?id=eq.${lead.id}`, { method: 'PATCH', body: patch, prefer: 'return=minimal' });
      await db('crm_activities', { method: 'POST', prefer: 'return=minimal', body: { lead_id: lead.id, event_type: body.event_type, metadata: smallObject(body.metadata) ?? {} } });
      if (body.event_type === 'handover_requested') await alert(`Call requested: ${lead.business_name} (${lead.vertical})`);
      return json(200, { ok: true });
    }
    return json(400, { error: 'Unknown action' });
  } catch (e) {
    console.error('crm-lead failed', e.message); // visible in Netlify function logs only
    return json(502, { error: `Our request system is temporarily unavailable${e.status ? ` (database ${e.status})` : ''}. Please try again, or email us.` });
  }
}

export const config = {
  path: '/api/crm-lead',
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
