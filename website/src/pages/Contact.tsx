import { useEffect, useState, type FormEvent } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { ContactActions, PageHead } from './shared.tsx';
import { exportConfig } from '../previews/export.ts';
import { Link } from '../router.tsx';
import { saveRequest } from '../demo/deliver.ts';
import { crmError, sourceCampaign, submitContact } from '../crm/track.ts';
import { CONTACT_EMAIL } from '../site.ts';

const CATEGORIES = ['Spa', 'Salon', 'Wellness studio', 'Clinic', 'Other appointment business'];

export function Contact() {
  const { profile, tenant, catalog, customised } = useDemo();
  const [failure, setFailure] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed' | 'unconnected'>('idle');
  const [payload, setPayload] = useState<object | null>(null);
  const [f, setF] = useState({ name: '', business: '', email: '', phone: '+91 ', locations: '1', category: 'Spa', notes: '' });
  const [consent, setConsent] = useState(false);
  const [trap, setTrap] = useState('');
  useEffect(() => {
    if (customised) setF(v => ({ ...v, business: v.business || profile.name, locations: String(profile.branches.length), category: profile.category === 'wellness' ? 'Wellness studio' : profile.category === 'salon' ? 'Salon' : 'Spa' }));
  }, [customised, profile]);

  const bind = (k: keyof typeof f) => ({ name: k, value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (trap) return; // honeypot: only bots fill the hidden field
    const body = {
      ...f, locations: Number(f.locations), consent,
      demo_config: customised ? { tenant, catalog } : null,
    };
    setPayload(body);
    setState('sending');
    const vertical = f.category === 'Salon' ? 'salon' : f.category === 'Clinic' ? 'clinic' : 'spa';
    const lead = {
      full_name: f.name, business_name: f.business, vertical, branch_count: Number(f.locations) || 1, phone: f.phone.trim(), email: f.email.trim(), city: '',
      source_campaign: sourceCampaign(), consent, notes: f.notes, category: f.category,
      generated_tenant_json: customised ? tenant : {}, generated_catalog_json: customised ? catalog : {},
    };
    const outcome = await submitContact(lead, body);
    setFailure(outcome === 'failed' ? crmError() : '');
    setState(outcome === 'sent' ? 'sent' : outcome === 'unconfigured' ? 'unconnected' : 'failed');
  };

  const saveCopy = () => saveRequest(payload!, tenant.slug);
  const [founder, setFounder] = useState(false);
  useEffect(() => setFounder(new URLSearchParams(location.search).has('founder') || sessionStorage.getItem('cs-founder') === '1'), []);

  return (
    <>
      <PageHead title="Book a Live Demo" text="Tell us about your business. We will walk through the platform with your set-up." />
      <section className="section soft">
        <div className="wrap contact">
          {state === 'sent' ? (
            <div className="card" role="status"><h2>Request received</h2><p>Thank you, {f.name}. Your details{customised ? ' and demo setup' : ''} have reached our team. We will contact you on {f.phone.trim() || f.email} to arrange your demo.</p></div>
          ) : (
            <form className="card" onSubmit={submit}>
              <label>Name<input {...bind('name')} required maxLength={120} autoComplete="name" /></label>
              <label>Business name<input {...bind('business')} required maxLength={160} autoComplete="organization" /></label>
              <label>Work email<input {...bind('email')} type="email" required maxLength={200} autoComplete="email" /></label>
              <label>Phone<input {...bind('phone')} type="tel" required maxLength={30} pattern="\+?[0-9 \-]{8,}" title="Include the country code and your number" autoComplete="tel" /></label>
              <label>Number of locations<input {...bind('locations')} type="number" required min={1} max={500} /></label>
              <label>Business category<select {...bind('category')}>{CATEGORIES.map(c => <option key={c}>{c}</option>)}</select></label>
              <label className="full">Notes<textarea {...bind('notes')} rows={4} maxLength={2000} /></label>
              <label className="hp" aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value={trap} onChange={e => setTrap(e.target.value)} /></label>
              <label className="check full"><input type="checkbox" required checked={consent} onChange={e => setConsent(e.target.checked)} />
                <span>I agree to be contacted about this request, as described in the <Link to="/privacy">privacy policy</Link>.</span></label>
              <button type="submit" className="btn primary full" disabled={state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Request demo'}</button>
              {state === 'failed' && (
                <div className="alert full" role="alert"><b>Your request was not sent.</b>{failure && <> {failure}</>} Please try again, or save a copy and send it to us directly.
                  <button type="button" className="link" onClick={saveCopy}>Save a copy</button></div>
              )}
              {state === 'unconnected' && (
                <div className="alert full" role="alert">
                  <b>Not sent: online delivery is not connected on this site yet.</b> You can also email us at <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
                  <button type="button" className="link" onClick={saveCopy}>Save your request as a file</button>
                  <details><summary>Setup instructions (site owner)</summary>
                    <p>Set <code>SUPABASE_URL</code> and <code>SUPABASE_SERVICE_ROLE_KEY</code> in Netlify (the CRM function), or <code>VITE_DEMO_WEBHOOK_URL</code>, or <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> after running <code>website/demo_requests.sql</code>. Then rebuild and redeploy.</p>
                  </details>
                </div>
              )}
            </form>
          )}
          <aside className="card">
            <h2>Attached to your request</h2>
            {customised ? (
              <>
                <p><b>{tenant.brand.name}</b> · {catalog.menus.standard.length} services</p>
                <ul>{catalog.branches.map((b, i) => <li key={b.id}>{b.shortName}, {b.city}: {b.rooms} rooms, {profile.branches[i].therapists} therapists</li>)}</ul>
              </>
            ) : <p>Nothing yet. <Link to="/explore#customise">Set up your business in the live demo</Link> and its configuration will be included.</p>}
            <p className="muted-note">Prefer email? <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a></p>
            <p className="muted-note">Or talk to us now:</p>
            <ContactActions message="Hello Cognitive Systems, I would like to book a demo." />
            {founder && <button type="button" className="btn" onClick={() => exportConfig(profile)}>Export Tenant Config</button>}
          </aside>
        </div>
      </section>
    </>
  );
}
