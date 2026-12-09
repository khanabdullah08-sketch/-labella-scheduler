import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { simNow, timeText, SECOND_SHIFT, WA_ID } from '../demo/schedule.ts';
import { saveRequest } from '../demo/deliver.ts';
import { CATEGORY_LABEL, DEFAULT_PROFILE, VERTICAL_LABEL, VOCAB, buildCatalog, buildTenant, sanitizeProfile, type Profile, type Vertical } from '../demo/tenant.ts';
import { addOn, bookFirst, editBooking, punchIn } from '../demo/actions.ts';
import { requestCall, sourceCampaign, startLead, track, type CrmLead } from '../crm/track.ts';
import { ChairQueue, Packages } from '../previews/Ops.tsx';
import { findSlot } from '../demo/schedule.ts';
import { useJarvis } from '../jarvis/Jarvis.tsx';
import { makeBranches } from '../jarvis/parser.ts';
import { pauseSpeaking, prefetch, resumeSpeaking, speak, stopSpeaking, unlockSpeech } from '../jarvis/voice.ts';
import { Link } from '../router.tsx';
import { Scheduler } from '../previews/Scheduler.tsx';
import { WhatsApp } from '../previews/WhatsApp.tsx';
import { Dashboard } from '../previews/Dashboard.tsx';
import { Inventory } from '../previews/Inventory.tsx';
import { exportConfig } from '../previews/export.ts';
import { Team } from '../previews/Team.tsx';
import { AuditLog } from '../previews/AuditLog.tsx';
import { GAP_MS, buildStages, clipLimitMs, estimateSeconds, introLine, readingMs, spokenDuration, type Tab } from '../tour/script.ts';

const WELCOME = 'Welcome to Cognitive Systems. Tell me a little about your business, and I shall build your console.';
const OPS_LABEL: Partial<Record<Vertical, string>> = { salon: 'Chair Queue', clinic: 'Packages' };
const tabsFor = (v: Vertical): [Tab, string][] => [['floor', VOCAB[v].units[0].toUpperCase() + VOCAB[v].units.slice(1)],
  ...(OPS_LABEL[v] ? [['ops', OPS_LABEL[v]!] as [Tab, string]] : []), ['team', 'Attendance'], ['concierge', 'WhatsApp'], ['stock', 'Stock & Laundry'], ['owner', 'Owner']];
const VERTICALS: Vertical[] = ['spa', 'salon', 'clinic'];
const asVertical = (v: unknown): Vertical | null => (VERTICALS.includes(v as Vertical) ? (v as Vertical) : null);

interface Lead { name: string; business: string; centres: number; contact: string; consent: boolean; vertical: Vertical }
const EMPTY: Lead = { name: '', business: '', centres: 2, contact: '', consent: false, vertical: 'spa' };

export const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
/** an Indian mobile number, with or without +91 */
export const isPhone = (v: string) => /^(\+?91)?[6-9]\d{9}$/.test(v.replace(/[\s-]/g, ''));
const contactError = (v: string) => (!v || isEmail(v) || isPhone(v) ? '' : 'Enter a work email or a 10-digit mobile number.');

const profileFor = (lead: Lead): Profile => sanitizeProfile({
  ...DEFAULT_PROFILE, category: lead.vertical, name: lead.business, branches: makeBranches(lead.centres, ['Delhi'], DEFAULT_PROFILE.branches),
});

function crmLead(lead: Lead, profile: Profile): CrmLead {
  const value = lead.contact.trim();
  return {
    full_name: lead.name.trim(), business_name: profile.name, vertical: lead.vertical, branch_count: profile.branches.length,
    phone: isPhone(value) ? value : '', email: isEmail(value) ? value : '', city: profile.branches[0].city,
    source_campaign: sourceCampaign(), consent: lead.consent, generated_tenant_json: buildTenant(profile), generated_catalog_json: buildCatalog(profile),
  };
}

/* same columns as the contact form (demo_requests.sql) */
function payload(lead: Lead, profile: Profile, note: string) {
  const value = lead.contact.trim();
  return {
    name: lead.name.trim(), business: profile.name, email: isEmail(value) ? value : '', phone: isPhone(value) ? value : '',
    locations: profile.branches.length, category: CATEGORY_LABEL[profile.category],
    notes: `${note}${lead.centres === 5 ? ' Visitor chose 5+ centres.' : ''}`,
    consent: lead.consent, demo_config: { tenant: buildTenant(profile), catalog: buildCatalog(profile) },
  };
}

function useFounder() {
  const [founder, setFounder] = useState(false);
  useEffect(() => setFounder(new URLSearchParams(location.search).has('founder') || sessionStorage.getItem('cs-founder') === '1'), []);
  return founder;
}

function Core({ active }: { active: boolean }) {
  return (
    <span className={'core' + (active ? ' active' : '')} aria-hidden="true">
      <span className="wave on"><i /><i /><i /><i /><i /></span>
    </span>
  );
}

const latecomers = (count: number) => (count >= 4 ? [count - 2, count - 1] : count >= 2 ? [count - 1] : []);

export function Walkthrough() {
  const demo = useDemo();
  const jarvis = useJarvis();
  const [phase, setPhase] = useState<'sleep' | 'card' | 'tour' | 'sandbox'>('sleep');
  const [lead, setLead] = useState(EMPTY);
  const [stage, setStage] = useState(0);
  const [run, setRun] = useState(0); // bumped to replay a stage
  const [paused, setPaused] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [caption, setCaption] = useState('');
  const [line, setLine] = useState('');
  const [wa, setWa] = useState(0);
  const [ring, setRing] = useState(0); // 0..1 of the pause before the next stage
  const [tab, setTab] = useState<Tab>('floor');
  const [calling, setCalling] = useState(false);
  const intro = useRef(true); // the duration announcement plays once, before stage 1
  const used = useRef(false);
  const live = useRef({ demo, muted: jarvis.muted, paused });
  live.current = { demo, muted: jarvis.muted, paused };

  const stages = useMemo(() => buildStages(demo.tenant.brand.name, demo.catalog, demo.vertical), [demo.tenant.brand.name, demo.catalog, demo.vertical]);
  const minutes = estimateSeconds(stages);
  const current = stages[stage];

  // a landing page or ?vertical= picks the business type before the card appears
  useEffect(() => {
    const v = asVertical(new URLSearchParams(location.search).get('vertical')) ?? asVertical(sessionStorage.getItem('cs-vertical'));
    if (v) setLead(l => ({ ...l, vertical: v }));
  }, []);
  useEffect(() => () => { stopSpeaking(); live.current.demo.resetBookings(); }, []);

  const quiet = () => { stopSpeaking(); setSpeaking(false); setPaused(false); setRing(0); };
  const enterSandbox = () => { quiet(); setCalling(false); setTab('floor'); setPhase('sandbox'); window.scrollTo(0, 0); };
  const startTour = () => { quiet(); intro.current = true; setStage(0); setRun(r => r + 1); setPhase('tour'); };
  const go = (to: number) => { if (to >= stages.length) return enterSandbox(); quiet(); intro.current = false; setStage(Math.max(0, to)); setRun(r => r + 1); };
  const skip = () => {
    unlockSpeech();
    if (phase !== 'tour') { demo.reset(); demo.update({ category: lead.vertical }); }
    enterSandbox();
  };

  // the sandbox: a clean sample day, with one person not yet arrived so a punch can be tried
  useEffect(() => {
    if (phase !== 'sandbox') return;
    const d = live.current.demo;
    d.resetBookings(); d.setView('simple'); d.setRole('owner'); d.setBranchId(d.catalog.branches[0].id);
    const count = d.profile.branches[0].therapists;
    if (count >= 2) d.setShift(`${d.catalog.branches[0].id}:${count - 1}`, { in: null });
  }, [phase, run]);

  /* the on-screen actions, in the order of each stage's cues */
  const act = (s: number, i: number) => {
    const d = live.current.demo;
    const br = d.catalog.branches[0], now = simNow(br), menu = d.catalog.menus[br.menu];
    const plain = menu.filter(m => m.id !== 'laser');
    const count = d.profile.branches[0].therapists;
    const scroll = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const unit = d.vocab.unit;
    if (s === 0) {
      if (i === 0 && bookFirst(d, 0, plain[0].id, 'Rhea (website)', 'web', now + 30, 'Website')) setCaption('Website booking received');
      if (i === 1 && bookFirst(d, 0, plain[1 % plain.length].id, 'Priya (WhatsApp)', 'wa-in', now + 60, 'WhatsApp concierge')) setCaption('WhatsApp booking received');
      // the day is busy, so try a few sizes of the same edit until one fits
      const tries = [null, null, [60, 30, 90, 120].map(later => ({ later })), [{ other: true }], [15, 30].map(extra => ({ extra }))][i];
      for (const change of tries ?? []) { const done = editBooking(d, 'web', change, 'Front Desk'); if (done) { setCaption(done); break; } }
    }
    if (s === 1) {
      if (d.vertical === 'spa') {
        if (i === 0) {
          const run = d.bookings.find(b => b.branch === br.id && b.start <= now && b.end > now);
          if (run) {
            d.setBookings(list => list.map(b => (b.id === run.id ? { ...b, end: now } : b)));
            d.log(`Session ended: ${unit} ${run.room}, cleaning gap started`, now, 'Front Desk');
            setCaption(`${unit} ${run.room} is now in its 15-minute cleaning gap`);
          }
        } else {
          const b = bookFirst(d, 0, plain[0].id, 'Next guest', 'next', now, 'Front Desk');
          if (b) setCaption(`Next guest placed at ${timeText(b.start)} in ${unit} ${b.room}`);
        }
      }
      if (d.vertical === 'salon') {
        if (i === 0 && bookFirst(d, 0, 'haircut', 'Walk-in guest', 'walkin-t', now, 'Front Desk')) setCaption('Walk-in added to the queue');
        if (i === 1) { addOn(d, 'walkin-t', 'Bond repair treatment', 1200, 'Stylist'); setCaption('Add-on applied: bill updated'); }
      }
      if (d.vertical === 'clinic') {
        if (i === 0) {
          const laser = menu.find(m => m.id === 'laser')!, o = laser.options[0];
          const slot = findSlot(d.bookings, br, count, now - 15, o.duration, 'laser');
          if (slot.ok) d.setBookings(list => [...list, { id: 'laser-now', branch: br.id, room: slot.room, therapist: slot.therapist, guest: 'Aarav (laser)', serviceId: 'laser', service: laser.name, start: now - 15, end: now - 15 + o.duration, price: o.price }]);
          setCaption('Laser session in progress: machine locked');
        }
        if (i === 1) { d.setOps({ consent: 1 }); d.log('Digital procedure consent signed by Aarav', now, 'Front Desk'); setCaption('Consent signed'); }
        if (i === 2) { d.setOps({ laser: 3, justDone: 1 }); d.log('Completed laser session 3 of 6 for Aarav', now, 'Doctor'); setCaption('Session 3 of 6 complete'); }
      }
    }
    if (s === 2) {
      const late = latecomers(count);
      if (late[i] !== undefined) punchIn(d, 0, late[i], i === 0 && late.length > 1 ? SECOND_SHIFT - 2 : undefined);
    }
    if (s === 3) setWa(i + 1);
    if (s === 4) {
      if (i === 0) {
        const mine = d.bookings.filter(b => b.branch === br.id && b.id !== WA_ID);
        if (mine[2]) editBooking(d, mine[2].id, { later: 30 }, 'Front Desk');
        const gone = mine[4];
        if (gone) { d.setBookings(list => list.filter(b => b.id !== gone.id)); d.log(`Cancelled ${gone.guest || 'guest'} at ${timeText(gone.start)} (₹${gone.price.toLocaleString('en-IN')})`, now, 'Front Desk'); }
      }
      if (i === 1) d.setRole('gm');
      if (i === 2) { d.setRole('owner'); d.setView('pro'); }
      if (i === 3) scroll('audit');
      if (i === 4) scroll('payroll');
    }
  };

  /* one clock drives narration, actions and auto-advance, so Pause freezes all three together */
  useEffect(() => {
    if (phase !== 'tour') return;
    const d = live.current.demo;
    d.resetBookings(); d.setView('simple'); d.setRole('desk'); d.setBranchId(d.catalog.branches[0].id);
    if (stage === 2) latecomers(d.profile.branches[0].therapists).forEach(i => d.setShift(`${d.catalog.branches[0].id}:${i}`, { in: null }));
    if (stage === 3) d.setBookings(list => list.filter(b => b.id !== WA_ID));
    setCaption('Live sample day'); setWa(0); setRing(0);
    window.scrollTo(0, 0);
    track('stage_viewed', { stage: stage + 1, title: stages[stage].title }, stage === stages.length - 1);

    const s = stages[stage];
    const clips = stage === 0 && intro.current ? [introLine(minutes), ...s.clips] : [...s.clips];
    const readFor = readingMs(s) + (clips.length > 2 ? 9000 : 0);
    let clip = 0, clipMs = 0, elapsed = 0, gap = 0, cue = 0, voiced = false;
    let alive = true;

    const say = () => {
      const mine = clip;
      setLine(clips[mine]);
      clipMs = 0;
      voiced = !live.current.muted;
      if (!voiced) return;
      speak(clips[mine], setSpeaking, () => { if (alive && mine === clip) next(); });
      if (clips[mine + 1]) prefetch(clips[mine + 1]);
    };
    const next = () => { clip++; if (clip < clips.length) say(); };
    say();

    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now(), dt = Math.min(1000, now - last);
      last = now;
      if (live.current.paused) return;
      elapsed += dt; clipMs += dt;
      while (cue < s.cues.length && elapsed >= s.cues[cue]) act(stage, cue++);
      if (live.current.muted) {
        voiced = false;
        if (clip < clips.length - 1 && elapsed > (readFor * (clip + 1)) / clips.length) { clip++; setLine(clips[clip]); }
      } else if (clip < clips.length && !voiced) say();           // unmuted mid-stage
      else if (clip < clips.length && clipMs > clipLimitMs(clips[clip])) next();
      const narrated = live.current.muted ? elapsed >= readFor : clip >= clips.length;
      if (!narrated || cue < s.cues.length) { gap = 0; return; }
      gap += dt;
      setRing(Math.min(1, gap / GAP_MS));
      if (gap >= GAP_MS) {
        clearInterval(timer);
        if (stage + 1 >= stages.length) enterSandbox(); else { intro.current = false; setStage(stage + 1); }
      }
    }, 100);
    return () => { alive = false; clearInterval(timer); };
  }, [phase, stage, run]); // eslint-disable-line react-hooks/exhaustive-deps

  const togglePause = () => {
    unlockSpeech();
    if (paused) resumeSpeaking(); else { pauseSpeaking(); setSpeaking(false); }
    setPaused(!paused);
  };
  const toggleMute = () => { if (!jarvis.muted) { stopSpeaking(); setSpeaking(false); } jarvis.toggleMute(); };

  const wake = () => {
    unlockSpeech(); // inside the click, so Safari and iOS allow speech
    setPhase('card');
    if (!jarvis.muted) speak(WELCOME, setSpeaking);
  };

  const launch = (tailored: boolean) => {
    unlockSpeech();
    demo.reset();
    used.current = false;
    if (tailored) {
      const profile = profileFor(lead);
      demo.update(profile);
      // sent at once, so a visitor who leaves mid-tour is not lost; the screen never claims it arrived
      void startLead(crmLead(lead, profile), payload(lead, profile, 'Launched the console walkthrough.'));
    } else { demo.update({ category: lead.vertical }); setLead({ ...EMPTY, vertical: lead.vertical }); }
    startTour();
  };

  const touring = phase === 'tour';
  const shown: Tab | null = touring ? current.tab : tab;
  const tabs = tabsFor(demo.vertical);
  const sampleStage = { caption };

  return (
    <div className="os">
      <header className="os-top">
        <Link to="/" className="logo"><span className="dot" /> Cognitive Systems</Link>
        <nav>
          <Link to="/platform" className="wide-only">Platform</Link>
          <Link to="/solutions" className="wide-only">Solutions</Link>
          <Link to="/contact" className="wide-only">Contact</Link>
          {(phase === 'sleep' || phase === 'card') && <button type="button" className="skip-btn" onClick={skip}>Skip Tour &amp; Try Console Now</button>}
          <Link to="/explore" className="wide-only">View Full Site</Link>
        </nav>
      </header>

      <main id="main" className={'os-main' + (touring ? ' touring' : '') + (phase === 'sandbox' ? ' sandbox' : '')}>
        {phase === 'sleep' && (
          <button type="button" className="wake" onClick={wake}>
            <Core active={false} />
            <h1>One Platform. Every {VOCAB[lead.vertical].centre[0].toUpperCase() + VOCAB[lead.vertical].centre.slice(1)}. Complete Operational Intelligence.</h1>
            <span className="prompt">Click anywhere to initialise Cognitive Systems</span>
          </button>
        )}

        {phase === 'card' && <Onboard lead={lead} setLead={setLead} speaking={speaking} launch={launch} skip={skip} />}

        {touring && (
          <section className="stage enter" key={`${stage}-${run}`} aria-labelledby="stage-title">
            <header>
              <h2 id="stage-title">{current.title}</h2>
              <span className="chip">{current.status}</span>
              <p aria-live="polite"><span className={'wave' + (speaking ? ' on' : '')} aria-hidden="true"><i /><i /><i /><i /><i /></span> {line}</p>
            </header>
            {shown === 'floor' && <><Scheduler compact caption={sampleStage.caption} />{stage === 0 && <AuditLog />}</>}
            {shown === 'ops' && <>{demo.vertical === 'salon' ? <ChairQueue compact /> : <Packages compact />}<Scheduler compact caption={caption} /></>}
            {shown === 'team' && <Team compact />}
            {shown === 'concierge' && <div className="duo"><WhatsApp step={wa} /><Scheduler compact caption={wa >= 4 ? 'Confirmed on the grid by the concierge' : 'Live sample day'} /></div>}
            {shown === 'owner' && <Dashboard />}
            {shown === null && <div className="panel handoff"><h4>{demo.tenant.brand.name} is ready to explore</h4><p>The sandbox opens by itself in a moment.</p><button type="button" className="btn primary" onClick={enterSandbox}>Open my console now</button></div>}
          </section>
        )}

        {phase === 'sandbox' && (
          <section className="stage enter" aria-labelledby="sandbox-title" onClickCapture={() => { if (!used.current) { used.current = true; track('sandbox_used'); } }}>
            <div className="sandbox-bar">
              <h2 id="sandbox-title">Interactive Sandbox Mode</h2>
              <span>Explore freely, or</span>
              <button type="button" onClick={startTour}>Replay Guided Tour</button>
              <button type="button" className="btn primary" aria-expanded={calling} onClick={() => setCalling(!calling)}>Request Live Setup Call</button>
            </div>
            {calling && <Handover lead={lead} setLead={setLead} />}
            <div className="tabs console-tabs" role="group" aria-label="Console sections">
              {tabs.map(([id, label]) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}
            </div>
            {tab === 'floor' && <><Scheduler /><AuditLog /></>}
            {tab === 'ops' && <>{demo.vertical === 'salon' ? <ChairQueue /> : <Packages />}<Scheduler compact caption="Changes appear here" /></>}
            {tab === 'team' && <Team />}
            {tab === 'concierge' && <div className="duo"><WhatsApp /><Scheduler compact caption="Concierge changes appear here" /></div>}
            {tab === 'stock' && <Inventory />}
            {tab === 'owner' && <Dashboard />}
          </section>
        )}
      </main>

      {phase !== 'sleep' && (
        <footer className="controls">
          <div className="voice">
            <span className={'wave' + (speaking ? ' on' : '')} aria-hidden="true"><i /><i /><i /><i /><i /></span>
            {jarvis.hasVoice ? <button type="button" onClick={toggleMute}>{jarvis.muted ? 'Unmute' : 'Mute'}</button> : <span>Text only</span>}
          </div>
          {touring && <>
            <div className="pips" role="group" aria-label={`Stage ${stage + 1} of ${stages.length}`}>
              {stages.map((s, i) => <button type="button" key={s.title} aria-label={`Stage ${i + 1}: ${s.title}`} aria-current={i === stage ? 'step' : undefined} className={i < stage ? 'done' : ''} onClick={() => go(i)} />)}
            </div>
            <div className="steps">
              <button type="button" onClick={() => { if (stage) go(stage - 1); else { quiet(); setPhase('card'); } }}>← Back</button>
              <button type="button" onClick={togglePause} aria-pressed={paused}>{paused ? '▶ Resume' : '⏸ Pause'}</button>
              <button type="button" onClick={() => go(stage + 1)}>
                <span className="ring" style={{ ['--p' as string]: ring }} aria-hidden="true" />Forward →
              </button>
            </div>
            <button type="button" className="subtle skip-main" onClick={skip}>Skip Tour &amp; Try Console Now</button>
          </>}
        </footer>
      )}
    </div>
  );
}

function Onboard({ lead, setLead, speaking, launch, skip }: { lead: Lead; setLead: (l: Lead) => void; speaking: boolean; launch: (tailored: boolean) => void; skip: () => void }) {
  const founder = useFounder();
  const [trap, setTrap] = useState('');
  const set = (patch: Partial<Lead>) => setLead({ ...lead, ...patch });
  const v = VOCAB[lead.vertical];
  const minutes = estimateSeconds(buildStages(lead.business || DEFAULT_PROFILE.name, buildCatalog(profileFor(lead)), lead.vertical));
  return (
    <div className="onboard enter">
      <Core active={speaking} />
      <p className="spoken" aria-live="polite">{WELCOME}</p>
      <form className="glass" onSubmit={e => { e.preventDefault(); if (!trap) launch(true); }}>
        <fieldset>
          <legend>Your business</legend>
          <div className="choices three">
            {VERTICALS.map(x => <button type="button" key={x} aria-pressed={lead.vertical === x} onClick={() => set({ vertical: x })}>{VERTICAL_LABEL[x]}</button>)}
          </div>
        </fieldset>
        <label>Business name<input required value={lead.business} onChange={e => set({ business: e.target.value })} placeholder="Aura Wellness" maxLength={40} pattern=".*\S.*" autoComplete="organization" /></label>
        <fieldset>
          <legend>Number of {v.centres}</legend>
          <div className="choices">
            {[1, 2, 3, 5].map(n => <button type="button" key={n} aria-pressed={lead.centres === n} onClick={() => set({ centres: n })}>{n === 5 ? '5+' : n}</button>)}
          </div>
        </fieldset>
        <label>Your name<input required value={lead.name} onChange={e => set({ name: e.target.value })} maxLength={80} pattern=".*\S.*" autoComplete="name" /></label>
        <label>WhatsApp number (+91) or work email
          <input required value={lead.contact} onChange={e => set({ contact: e.target.value })} placeholder="+91 98765 43210" maxLength={200}
            ref={el => el?.setCustomValidity(contactError(lead.contact.trim()))} />
        </label>
        <label className="hp" aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value={trap} onChange={e => setTrap(e.target.value)} /></label>
        <label className="check"><input type="checkbox" required checked={lead.consent} onChange={e => set({ consent: e.target.checked })} /><span>I agree to Cognitive Systems saving these details and contacting me about this demo (<Link to="/privacy">privacy draft</Link>).</span></label>
        <button type="submit" className="btn primary">Launch My Custom Console</button>
        <p className="fine">A guided tour of {spokenDuration(minutes)}, skippable at any point.</p>
        <button type="button" className="subtle" onClick={() => launch(false)}>Preview with Sample {lead.vertical === 'clinic' ? 'Clinic' : lead.vertical === 'salon' ? 'Salon' : 'Spa'}</button>
        <button type="button" className="subtle" onClick={skip}>Skip Tour &amp; Try Console Now</button>
        {founder && <button type="button" className="subtle" onClick={() => exportConfig(profileFor(lead))}>Export tenant.json</button>}
      </form>
    </div>
  );
}

function Handover({ lead, setLead }: { lead: Lead; setLead: (l: Lead) => void }) {
  const { profile, tenant } = useDemo();
  const founder = useFounder();
  const [trap, setTrap] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed' | 'unconfigured'>('idle');
  const body = payload(lead, profile, 'Live set-up call requested from the sandbox.');
  const set = (patch: Partial<Lead>) => setLead({ ...lead, ...patch });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (trap) return;
    setState('sending');
    const r = await requestCall(crmLead(lead, profile), body, 'Live set-up call requested from the sandbox.');
    setState(r === 'sent' ? 'sent' : r);
  };

  if (state === 'sent') return <div className="panel" role="status"><h4>Request received</h4><p>Your details and configuration were delivered. We will contact you to arrange the call.</p></div>;
  return (
    <form className="panel call" onSubmit={submit}>
      <label>Your name<input required value={lead.name} onChange={e => set({ name: e.target.value })} maxLength={80} autoComplete="name" /></label>
      <label>WhatsApp number (+91) or work email
        <input required value={lead.contact} onChange={e => set({ contact: e.target.value })} maxLength={200} ref={el => el?.setCustomValidity(contactError(lead.contact.trim()))} />
      </label>
      <label className="hp" aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value={trap} onChange={e => setTrap(e.target.value)} /></label>
      <label className="check"><input type="checkbox" required checked={lead.consent} onChange={e => set({ consent: e.target.checked })} /><span>I agree to be contacted about this request (<Link to="/privacy">privacy draft</Link>).</span></label>
      <button type="submit" className="btn primary" disabled={state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Confirm Live Handover Call'}</button>
      {founder && <button type="button" className="btn" onClick={() => exportConfig(profile)}>Export Tenant Config</button>}
      {(state === 'failed' || state === 'unconfigured') && (
        <div className="alert" role="alert">
          <b>{state === 'failed' ? 'Your request was not sent.' : 'Not sent: online delivery is not connected on this site yet.'}</b>
          <button type="button" className="link" onClick={() => saveRequest(body, tenant.slug)}>Save your request as a file</button>
        </div>
      )}
    </form>
  );
}
