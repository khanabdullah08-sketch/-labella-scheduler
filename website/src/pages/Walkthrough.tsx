import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { checkSlot, inr, simNow, timeText } from '../demo/schedule.ts';
import { CONNECTED, deliver, saveRequest } from '../demo/deliver.ts';
import { CATEGORY_LABEL, DEFAULT_PROFILE, buildCatalog, buildTenant, sanitizeProfile, type Profile } from '../demo/tenant.ts';
import { useJarvis } from '../jarvis/Jarvis.tsx';
import { makeBranches } from '../jarvis/parser.ts';
import { pauseSpeaking, prefetch, resumeSpeaking, speak, stopSpeaking, unlockSpeech } from '../jarvis/voice.ts';
import { Link } from '../router.tsx';
import { Scheduler } from '../previews/Scheduler.tsx';
import { Team } from '../previews/Team.tsx';
import { WhatsApp } from '../previews/WhatsApp.tsx';
import { Dashboard } from '../previews/Dashboard.tsx';
import { Inventory } from '../previews/Inventory.tsx';
import { exportConfig } from '../previews/export.ts';
import { GAP_MS, buildStages, clipLimitMs, estimateSeconds, introLine, readingMs, spokenDuration, type Tab } from '../tour/script.ts';

const WELCOME = 'Welcome to Cognitive Systems. Tell me a little about your business, and I shall build your console.';
const TABS: [Tab, string][] = [['floor', 'Rooms'], ['team', 'Team'], ['concierge', 'WhatsApp'], ['stock', 'Stock & Laundry'], ['owner', 'Owner']];

interface Lead { name: string; business: string; centres: number; contact: string; consent: boolean }
const EMPTY: Lead = { name: '', business: '', centres: 2, contact: '', consent: false };

export const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
/** an Indian mobile number, with or without +91 */
export const isPhone = (v: string) => /^(\+?91)?[6-9]\d{9}$/.test(v.replace(/[\s-]/g, ''));
const contactError = (v: string) => (!v || isEmail(v) || isPhone(v) ? '' : 'Enter a work email or a 10-digit mobile number.');

const profileFor = (lead: Lead): Profile => sanitizeProfile({
  ...DEFAULT_PROFILE, name: lead.business, branches: makeBranches(lead.centres, ['Delhi'], DEFAULT_PROFILE.branches),
});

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
  const live = useRef({ demo, muted: jarvis.muted, paused });
  live.current = { demo, muted: jarvis.muted, paused };

  const stages = useMemo(() => buildStages(demo.tenant.brand.name, demo.catalog), [demo.tenant.brand.name, demo.catalog]);
  const minutes = estimateSeconds(stages);
  const current = stages[stage];

  useEffect(() => () => { stopSpeaking(); live.current.demo.resetBookings(); }, []);

  const quiet = () => { stopSpeaking(); setSpeaking(false); setPaused(false); setRing(0); };
  const enterSandbox = () => { quiet(); demo.resetBookings(); demo.setView('simple'); setTab('floor'); setCalling(false); setPhase('sandbox'); window.scrollTo(0, 0); };
  const startTour = () => { quiet(); intro.current = true; setStage(0); setRun(r => r + 1); setPhase('tour'); };
  const go = (to: number) => { if (to >= stages.length) return enterSandbox(); quiet(); intro.current = false; setStage(Math.max(0, to)); setRun(r => r + 1); };

  /* the on-screen actions, in the order of each stage's cues */
  const act = (s: number, i: number) => {
    const d = live.current.demo;
    const branch = d.catalog.branches[0];
    const now = simNow(branch);
    const scroll = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (s === 0 && i === 0) {
      const service = d.catalog.menus[branch.menu][0], o = service.options[0];
      for (let t = Math.ceil(now / 30) * 30; t + o.duration <= branch.closeMin; t += 30) {
        const slot = checkSlot(d.bookings, branch, d.profile.branches[0].therapists, t, o.duration);
        if (!slot.ok) continue;
        d.setBookings(list => [...list, { id: 'auto', branch: branch.id, room: slot.room, therapist: slot.therapist, guest: 'New booking', serviceId: service.id, service: service.name, start: t, end: t + o.duration, price: o.price }]);
        d.setHighlight('auto');
        setCaption(`Booked: ${service.name} at ${timeText(t)}, Room ${slot.room}, ${inr(o.price)}`);
        break;
      }
    }
    if (s === 0 && i === 1 && d.catalog.branches[1]) { d.setBranchId(d.catalog.branches[1].id); setCaption(`Now showing ${d.catalog.branches[1].shortName}`); }
    if (s === 1) {
      const last = d.profile.branches[0].therapists - 1;
      if (i === 0) d.setShift(`${branch.id}:${last}`, { in: now, out: null });
      else {
        const free = Array.from({ length: last }, (_, t) => t).find(t => !d.bookings.some(b => b.branch === branch.id && b.therapist === t && b.end > now));
        if (free !== undefined) d.setShift(`${branch.id}:${free}`, { out: now });
      }
    }
    if (s === 2) setWa(i + 1);
    if (s === 3) {
      if (i === 0) {
        const running = d.bookings.find(b => b.branch === branch.id && b.start <= now && b.end > now);
        if (running) d.setBookings(list => list.map(b => (b.id === running.id ? { ...b, end: now } : b)));
      } else {
        const done = d.bookings.filter(b => b.branch === branch.id && b.end <= now).length;
        d.setWash(branch.id, i === 1 ? { washing: done, clean: 0 } : { washing: 0, clean: done });
      }
    }
    if (s === 4) {
      if (i === 0) d.setView('pro');
      if (i === 1) scroll('retention');
      if (i === 2) scroll('payroll');
    }
  };

  /* one clock drives narration, actions and auto-advance, so Pause freezes all three together */
  useEffect(() => {
    if (phase !== 'tour') return;
    const d = live.current.demo;
    d.resetBookings(); d.setView('simple'); d.setBranchId(d.catalog.branches[0].id);
    setCaption('Live sample day'); setWa(0); setRing(0);
    window.scrollTo(0, 0);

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
    if (tailored) {
      const profile = profileFor(lead);
      demo.update(profile);
      // sent at once, so a visitor who leaves mid-tour is not lost; the screen never claims it arrived
      if (CONNECTED) deliver(payload(lead, profile, 'Launched the console walkthrough.')).catch(() => {});
    } else setLead(EMPTY);
    startTour();
  };

  const touring = phase === 'tour';
  const shown: Tab | null = touring ? current.tab : tab;

  return (
    <div className="os">
      <header className="os-top">
        <Link to="/" className="logo"><span className="dot" /> Cognitive Systems</Link>
        <nav>
          <Link to="/platform" className="wide-only">Platform</Link>
          <Link to="/solutions" className="wide-only">Solutions</Link>
          <Link to="/contact" className="wide-only">Contact</Link>
          <Link to="/explore">View Full Site</Link>
        </nav>
      </header>

      <main id="main" className={'os-main' + (touring ? ' touring' : '') + (phase === 'sandbox' ? ' sandbox' : '')}>
        {phase === 'sleep' && (
          <button type="button" className="wake" onClick={wake}>
            <Core active={false} />
            <h1>One Platform. Every Centre. Complete Operational Intelligence.</h1>
            <span className="prompt">Click anywhere to initialise Cognitive Systems</span>
          </button>
        )}

        {phase === 'card' && <Onboard lead={lead} setLead={setLead} speaking={speaking} launch={launch} />}

        {touring && (
          <section className="stage enter" key={`${stage}-${run}`} aria-labelledby="stage-title">
            <header>
              <h2 id="stage-title">{current.title}</h2>
              <span className="chip">{current.status}</span>
              <p aria-live="polite"><span className={'wave' + (speaking ? ' on' : '')} aria-hidden="true"><i /><i /><i /><i /><i /></span> {line}</p>
            </header>
            {shown === 'floor' && <Scheduler compact caption={caption} />}
            {shown === 'team' && <Team compact />}
            {shown === 'concierge' && <div className="duo"><WhatsApp step={wa} /><Scheduler compact caption={wa >= 3 ? 'Moved by the concierge: 4 PM to 6 PM' : 'Live sample day'} /></div>}
            {shown === 'stock' && <Inventory compact />}
            {shown === 'owner' && <Dashboard />}
            {shown === null && <div className="panel handoff"><h4>{demo.tenant.brand.name} is ready to explore</h4><p>The sandbox opens by itself in a moment.</p><button type="button" className="btn primary" onClick={enterSandbox}>Open my console now</button></div>}
          </section>
        )}

        {phase === 'sandbox' && (
          <section className="stage enter" aria-labelledby="sandbox-title">
            <div className="sandbox-bar">
              <h2 id="sandbox-title">Interactive Sandbox Mode</h2>
              <span>Explore freely, or</span>
              <button type="button" onClick={startTour}>Replay Guided Tour</button>
              <button type="button" className="btn primary" aria-expanded={calling} onClick={() => setCalling(!calling)}>Request Live Setup Call</button>
            </div>
            {calling && <Handover lead={lead} setLead={setLead} />}
            <div className="tabs console-tabs" role="group" aria-label="Console sections">
              {TABS.map(([id, label]) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}
            </div>
            {tab === 'floor' && <Scheduler />}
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
            <button type="button" className="subtle" onClick={enterSandbox}>Skip Tour &amp; Try Console Now</button>
          </>}
        </footer>
      )}
    </div>
  );
}

function Onboard({ lead, setLead, speaking, launch }: { lead: Lead; setLead: (l: Lead) => void; speaking: boolean; launch: (tailored: boolean) => void }) {
  const founder = useFounder();
  const [trap, setTrap] = useState('');
  const set = (patch: Partial<Lead>) => setLead({ ...lead, ...patch });
  const minutes = estimateSeconds(buildStages(lead.business || DEFAULT_PROFILE.name, buildCatalog(profileFor(lead))));
  return (
    <div className="onboard enter">
      <Core active={speaking} />
      <p className="spoken" aria-live="polite">{WELCOME}</p>
      <form className="glass" onSubmit={e => { e.preventDefault(); if (!trap) launch(true); }}>
        <label>Business name<input required value={lead.business} onChange={e => set({ business: e.target.value })} placeholder="Aura Wellness" maxLength={40} pattern=".*\S.*" autoComplete="organization" /></label>
        <fieldset>
          <legend>Number of centres</legend>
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
        <p className="fine">A guided tour of {spokenDuration(minutes)}.{CONNECTED ? '' : ' Online delivery is not connected on this site yet, so nothing is sent.'}</p>
        <button type="button" className="subtle" onClick={() => launch(false)}>Preview with Sample Spa</button>
        {founder && <button type="button" className="subtle" onClick={() => exportConfig(profileFor(lead))}>Export tenant.json</button>}
      </form>
    </div>
  );
}

function Handover({ lead, setLead }: { lead: Lead; setLead: (l: Lead) => void }) {
  const { profile, tenant } = useDemo();
  const founder = useFounder();
  const [trap, setTrap] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed' | 'unconnected'>('idle');
  const body = payload(lead, profile, 'Live set-up call requested from the sandbox.');
  const set = (patch: Partial<Lead>) => setLead({ ...lead, ...patch });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (trap) return;
    if (!CONNECTED) { setState('unconnected'); return; }
    setState('sending');
    try { await deliver(body); setState('sent'); } catch { setState('failed'); }
  };

  if (state === 'sent') return <div className="panel" role="status"><h4>Request received</h4><p>Your details and configuration were delivered.</p></div>;
  return (
    <form className="panel call" onSubmit={submit}>
      <label>Your name<input required value={lead.name} onChange={e => set({ name: e.target.value })} maxLength={80} autoComplete="name" /></label>
      <label>WhatsApp number (+91) or work email
        <input required value={lead.contact} onChange={e => set({ contact: e.target.value })} maxLength={200} ref={el => el?.setCustomValidity(contactError(lead.contact.trim()))} />
      </label>
      <label className="hp" aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value={trap} onChange={e => setTrap(e.target.value)} /></label>
      <label className="check"><input type="checkbox" required checked={lead.consent} onChange={e => set({ consent: e.target.checked })} /><span>I agree to be contacted about this request (<Link to="/privacy">privacy draft</Link>).</span></label>
      <button type="submit" className="btn primary" disabled={state === 'sending'}>{state === 'sending' ? 'Sending…' : `Request a call about ${tenant.brand.name}`}</button>
      {founder && <button type="button" className="btn" onClick={() => exportConfig(profile)}>Export Tenant Config</button>}
      {(state === 'failed' || state === 'unconnected') && (
        <div className="alert" role="alert">
          <b>{state === 'failed' ? 'Your request was not sent.' : 'Not sent: online delivery is not connected on this site yet.'}</b>
          <button type="button" className="link" onClick={() => saveRequest(body, tenant.slug)}>Save your request as a file</button>
        </div>
      )}
    </form>
  );
}
