import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { checkSlot, inr, timeText } from '../demo/schedule.ts';
import { CONNECTED, deliver, saveRequest } from '../demo/deliver.ts';
import { CATEGORY_LABEL, DEFAULT_PROFILE } from '../demo/tenant.ts';
import { useJarvis } from '../jarvis/Jarvis.tsx';
import { makeBranches } from '../jarvis/parser.ts';
import { stopSpeaking, unlockSpeech } from '../jarvis/voice.ts';
import { Link } from '../router.tsx';
import { Scheduler } from '../previews/Scheduler.tsx';
import { WhatsApp } from '../previews/WhatsApp.tsx';
import { Dashboard } from '../previews/Dashboard.tsx';
import { Inventory } from '../previews/Inventory.tsx';
import { exportConfig } from '../previews/export.ts';

const WELCOME = 'Welcome to Cognitive Systems. If you leave your details below, I can set up a live operational demo tailored to your business.';
const STAGES = [
  { title: 'Multi-Centre Smart Scheduler', status: 'Live', say: 'Here, every centre shares one schedule. Watch as I reserve a room and a therapist together, so neither is double-booked.' },
  { title: 'AI WhatsApp Concierge', status: 'Active Rollout', say: 'The concierge is designed to book and reschedule at any hour. Observe as a guest asks to move from four to six, and the schedule follows.' },
  { title: 'Owner Intelligence', status: 'Live', say: 'This is your day at a glance, with bookings and revenue in rupees. Now I shall open the Pro view, comparing your centres side by side.' },
  { title: 'Inventory & Financial Sync', status: 'Roadmap Preview', say: 'This is a preview of what is on our roadmap. Each therapy will deduct its consumables, and revenue will be summarised ready for GST.' },
  { title: 'Ready for Deployment', status: 'Your set-up', say: 'Your tailored configuration is ready. Do review it, then confirm a live handover call whenever you wish.' },
];

function Core({ active }: { active: boolean }) {
  return (
    <span className={'core' + (active ? ' active' : '')} aria-hidden="true">
      <span className="wave on"><i /><i /><i /><i /><i /></span>
    </span>
  );
}

export function Walkthrough() {
  const demo = useDemo();
  const jarvis = useJarvis();
  const [phase, setPhase] = useState<'sleep' | 'card' | 'tour'>('sleep');
  const [stage, setStage] = useState(0);
  const [run, setRun] = useState(0); // bumped by Replay
  const [caption, setCaption] = useState('');
  const [business, setBusiness] = useState('');
  const [centres, setCentres] = useState(2);
  const [contact, setContact] = useState('');
  const live = useRef({ demo, jarvis });
  live.current = { demo, jarvis };

  useEffect(() => () => { stopSpeaking(); live.current.demo.resetBookings(); }, []);

  /* book the first free afternoon slot at the first centre, as the stage's live demonstration */
  const autoBook = (done: (time: string, service: string) => string) => {
    const { catalog, profile, bookings, setBookings, setHighlight } = live.current.demo;
    const branch = catalog.branches[0], service = catalog.menus[branch.menu][0], o = service.options[0];
    for (let t = Math.max(branch.openMin, 780); t + o.duration <= branch.closeMin; t += 30) {
      const slot = checkSlot(bookings, branch, profile.branches[0].therapists, t, o.duration);
      if (!slot.ok) continue;
      setBookings(list => [...list, { id: 'auto', branch: branch.id, room: slot.room, therapist: slot.therapist, guest: 'New booking', serviceId: service.id, service: service.name, start: t, end: t + o.duration, price: o.price }]);
      setHighlight('auto');
      setCaption(done(timeText(t), `${service.name}, Room ${slot.room}`));
      return;
    }
  };

  // each stage: clean sample day, narration, then its demonstration
  useEffect(() => {
    if (phase !== 'tour') return;
    const d = live.current.demo;
    d.resetBookings(); d.setView('simple'); d.setBranchId(d.catalog.branches[0].id);
    setCaption('Live sample schedule');
    live.current.jarvis.announce(STAGES[stage].say);
    const timers: ReturnType<typeof setTimeout>[] = [];
    const later = (ms: number, fn: () => void) => timers.push(setTimeout(fn, ms));
    if (stage === 0) later(2200, () => autoBook((t, what) => `Booked just now: ${what} at ${t}`));
    if (stage === 1) later(2900, () => setCaption('Moved by the concierge: 4 PM to 6 PM'));
    if (stage === 2) later(4500, () => live.current.demo.setView('pro'));
    if (stage === 3) later(2800, () => autoBook((t, what) => `${what} at ${t} added: stock below is deducted`));
    return () => timers.forEach(clearTimeout);
  }, [phase, stage, run]);

  const wake = () => {
    unlockSpeech(); // inside the click, so Safari and iOS allow speech
    setPhase('card');
    jarvis.announce(WELCOME);
  };

  const begin = (tailored: boolean) => {
    demo.reset();
    if (tailored) demo.update({ name: business.trim() || DEFAULT_PROFILE.name, branches: makeBranches(centres, ['Delhi'], DEFAULT_PROFILE.branches) });
    setStage(0);
    setPhase('tour');
  };

  const replay = () => {
    if (jarvis.muted) jarvis.toggleMute();
    if (phase === 'card') jarvis.announce(WELCOME);
    else setRun(r => r + 1);
  };

  return (
    <div className="os">
      <header className="os-top">
        <Link to="/" className="logo"><span className="dot" /> Cognitive Systems</Link>
        <nav>
          <Link to="/platform" className="wide-only">Platform</Link>
          <Link to="/solutions" className="wide-only">Solutions</Link>
          <Link to="/contact" className="wide-only">Contact</Link>
          <Link to="/explore">{phase === 'tour' ? 'Exit Walkthrough / View Full Site' : 'View Full Site'}</Link>
        </nav>
      </header>
      {phase === 'tour' && (
        <div className="progress" role="progressbar" aria-valuemin={1} aria-valuemax={5} aria-valuenow={stage + 1}>
          <div><i style={{ width: `${((stage + 1) / STAGES.length) * 100}%` }} /></div>
          <span>{stage + 1} of {STAGES.length}</span>
        </div>
      )}

      <main id="main" className="os-main">
        {phase === 'sleep' && (
          <button type="button" className="wake" onClick={wake}>
            <Core active={false} />
            <h1>One Platform. Every Centre. Complete Operational Intelligence.</h1>
            <span className="prompt">Click anywhere to initialise Cognitive Systems</span>
          </button>
        )}

        {phase === 'card' && (
          <div className="onboard enter">
            <Core active={jarvis.speaking} />
            <p className="spoken" aria-live="polite">{WELCOME}</p>
            <form className="glass" onSubmit={e => { e.preventDefault(); begin(true); }}>
              <label>Business name<input value={business} onChange={e => setBusiness(e.target.value)} placeholder="Aura Wellness" maxLength={40} autoComplete="organization" /></label>
              <fieldset>
                <legend>Number of centres</legend>
                <div className="choices">
                  {[1, 2, 3, 5].map(n => <button type="button" key={n} aria-pressed={centres === n} onClick={() => setCentres(n)}>{n === 5 ? '5+' : n}</button>)}
                </div>
              </fieldset>
              <label>Work email or WhatsApp number<input value={contact} onChange={e => setContact(e.target.value)} placeholder="you@business.com or +91 98765 43210" maxLength={200} /></label>
              <button type="submit" className="btn primary">Start My Live Walkthrough</button>
              <button type="button" className="subtle" onClick={() => begin(false)}>Skip &amp; Explore with Sample Spa</button>
              <p className="fine">Nothing is sent unless you confirm at the end. <Link to="/privacy">Privacy (draft)</Link></p>
            </form>
          </div>
        )}

        {phase === 'tour' && (
          <section className="stage enter" key={`${stage}-${run}`} aria-labelledby="stage-title">
            <header>
              <h2 id="stage-title">{STAGES[stage].title}</h2>
              <span className="chip">{STAGES[stage].status}</span>
              <p aria-live="polite">{STAGES[stage].say}</p>
            </header>
            {stage === 0 && <Scheduler compact caption={caption} />}
            {stage === 1 && <div className="duo"><WhatsApp auto="Reschedule 4 PM to 6 PM" /><Scheduler compact caption={caption} /></div>}
            {stage === 2 && <Dashboard compact />}
            {stage === 3 && <><p className="note" role="status">{caption}</p><Inventory /></>}
            {stage === 4 && <Handover business={business} centres={centres} contact={contact} setContact={setContact} />}
          </section>
        )}
      </main>

      {phase !== 'sleep' && (
        <footer className="controls">
          <div className="voice">
            <span className={'wave' + (jarvis.speaking ? ' on' : '')} aria-hidden="true"><i /><i /><i /><i /><i /></span>
            {jarvis.hasVoice ? <>
              <button type="button" onClick={jarvis.toggleMute}>{jarvis.muted ? 'Unmute' : 'Mute'}</button>
              <button type="button" onClick={replay}>Replay</button>
            </> : <span>Text only</span>}
          </div>
          {phase === 'tour' && (
            <div className="steps">
              <button type="button" onClick={() => { if (stage) setStage(stage - 1); else { stopSpeaking(); setPhase('card'); } }}>Back</button>
              {stage < STAGES.length - 1 && <button type="button" className="btn primary" onClick={() => setStage(stage + 1)}>Next Feature →</button>}
            </div>
          )}
        </footer>
      )}
    </div>
  );
}

function Handover({ business, centres, contact, setContact }: { business: string; centres: number; contact: string; setContact: (v: string) => void }) {
  const { profile, tenant, catalog } = useDemo();
  const [consent, setConsent] = useState(false);
  const [trap, setTrap] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed' | 'unconnected'>('idle');
  const [founder, setFounder] = useState(false);
  useEffect(() => setFounder(new URLSearchParams(location.search).has('founder') || sessionStorage.getItem('cs-founder') === '1'), []);

  const value = contact.trim();
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  const isPhone = /^\+?[0-9 -]{8,20}$/.test(value);
  // same columns as the contact form (demo_requests.sql)
  const body = {
    name: '', business: business.trim() || tenant.brand.name, email: isEmail ? value : '', phone: isPhone ? value : '',
    locations: profile.branches.length, category: CATEGORY_LABEL[profile.category],
    notes: `Live handover call requested from the walkthrough.${centres === 5 ? ' Visitor chose 5+ centres.' : ''}`,
    consent, demo_config: { tenant, catalog },
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (trap) return;
    if (!CONNECTED) { setState('unconnected'); return; }
    setState('sending');
    try { await deliver(body); setState('sent'); } catch { setState('failed'); }
  };

  return (
    <div className="handover">
      <div className="panel">
        <h4>{tenant.brand.name}</h4>
        <ul>{catalog.branches.map(b => <li key={b.id}><b>{b.shortName}</b> · {b.rooms} rooms · {timeText(b.openMin)} – {timeText(b.closeMin)}</li>)}</ul>
        <p>{catalog.menus.standard.length} sample therapies from {inr(Math.min(...catalog.menus.standard.map(s => s.options[0].price)))}. Centre names, hours and prices are placeholders we adjust with you.</p>
        {founder && <button type="button" className="btn" onClick={() => exportConfig(profile)}>Export Tenant Config</button>}
      </div>
      {state === 'sent' ? <div className="panel" role="status"><h4>Request received</h4><p>Your details and configuration were delivered.</p></div> : (
        <form className="panel" onSubmit={submit}>
          <label>Work email or WhatsApp number
            <input value={contact} required maxLength={200} onChange={e => { setContact(e.target.value); e.target.setCustomValidity(''); }}
              ref={el => el?.setCustomValidity(!value || isEmail || isPhone ? '' : 'Enter an email address or a phone number.')} />
          </label>
          <label className="hp" aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value={trap} onChange={e => setTrap(e.target.value)} /></label>
          <label className="check"><input type="checkbox" required checked={consent} onChange={e => setConsent(e.target.checked)} /><span>I agree to be contacted about this request (<Link to="/privacy">privacy draft</Link>).</span></label>
          <button type="submit" className="btn primary" disabled={state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Confirm Live Handover Call'}</button>
          {(state === 'failed' || state === 'unconnected') && (
            <div className="alert" role="alert">
              <b>{state === 'failed' ? 'Your request was not sent.' : 'Not sent: online delivery is not connected on this site yet.'}</b>
              <button type="button" className="link" onClick={() => saveRequest(body, tenant.slug)}>Save your request as a file</button>
            </div>
          )}
        </form>
      )}
    </div>
  );
}
