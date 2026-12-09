import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { LATE_AFTER, SECOND_SHIFT, WA_ID, findSlot, setClock, shiftStart, simNow, timeText } from '../demo/schedule.ts';
import { saveRequest } from '../demo/deliver.ts';
import { CATEGORY_LABEL, DEFAULT_PROFILE, VERTICAL_LABEL, VOCAB, buildCatalog, buildTenant, sanitizeProfile, type Profile, type Vertical } from '../demo/tenant.ts';
import { addOn, bookFirst, editBooking, punchIn } from '../demo/actions.ts';
import { requestCall, sourceCampaign, startLead, track, type CrmLead } from '../crm/track.ts';
import { ChairQueue, Packages, SpaSuites } from '../previews/Ops.tsx';
import { GuestBooking, HOLD_ID } from '../previews/GuestBooking.tsx';
import { useJarvis } from '../jarvis/Jarvis.tsx';
import { makeBranches } from '../jarvis/parser.ts';
import { pauseSpeaking, prefetch, resumeSpeaking, speak, stopSpeaking, unlockSpeech } from '../jarvis/voice.ts';
import { Overview } from './Overview.tsx';
import { ContactActions } from './shared.tsx';
import { CONTACT_EMAIL } from '../site.ts';
import { BY_ID } from '../tour/narrationManifest.ts';
import { Link } from '../router.tsx';
import { Scheduler } from '../previews/Scheduler.tsx';
import { WhatsApp } from '../previews/WhatsApp.tsx';
import { Dashboard } from '../previews/Dashboard.tsx';
import { Inventory } from '../previews/Inventory.tsx';
import { exportConfig } from '../previews/export.ts';
import { Team } from '../previews/Team.tsx';
import { AuditLog } from '../previews/AuditLog.tsx';
import { BREATH_MS, GAP_MS, buildChapters, captionAt, chapterSeconds, clipLimitMs, estimateSeconds, minutesText, readingMs, remainingSeconds, type Tab } from '../tour/script.ts';

const WELCOME = BY_ID.onboard.text;
const OPS_LABEL: Record<Vertical, string> = { spa: 'Suites & Memberships', salon: 'Chair Queue', clinic: 'Packages' };
const tabsFor = (v: Vertical): [Tab, string][] => [['floor', VOCAB[v].units[0].toUpperCase() + VOCAB[v].units.slice(1)], ['booking', 'Booking Link'],
  ['ops', OPS_LABEL[v]], ['team', 'Attendance'], ['concierge', 'WhatsApp'], ['stock', 'Stock & Laundry'], ['intel', 'Owner']];
const OpsPanel = ({ v, compact }: { v: Vertical; compact?: boolean }) => (v === 'salon' ? <ChairQueue compact={compact} /> : v === 'clinic' ? <Packages compact={compact} /> : <SpaSuites compact={compact} />);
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


export function Walkthrough() {
  const demo = useDemo();
  const jarvis = useJarvis();
  const [phase, setPhase] = useState<'sleep' | 'card' | 'tour' | 'sandbox'>('sleep');
  const [lead, setLead] = useState(EMPTY);
  const [stage, setStage] = useState(0);
  const [run, setRun] = useState(0); // bumped to replay a chapter
  const [paused, setPaused] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [caption, setCaption] = useState('');
  const [line, setLine] = useState('');
  const [beat, setBeat] = useState(0); // what a chapter has shown so far (guest steps, chat messages, hand-over steps)
  const [ring, setRing] = useState(0); // 0..1 of the pause before the next step
  const [prog, setProg] = useState(0); // 0..1 of the current step
  const [cap, setCap] = useState(''); // the piece of the line being spoken now
  const [tab, setTab] = useState<Tab>('floor');
  const [calling, setCalling] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const intro = useRef(true); // the duration announcement plays once, before chapter 1
  const used = useRef(false);
  const live = useRef({ demo, muted: jarvis.muted, paused });
  live.current = { demo, muted: jarvis.muted, paused };

  const chapters = useMemo(() => buildChapters(demo.vertical), [demo.vertical]);
  const total = estimateSeconds(chapters);
  const current = chapters[stage];

  // a landing page or ?vertical= picks the business type before the card appears
  useEffect(() => {
    const v = asVertical(new URLSearchParams(location.search).get('vertical')) ?? asVertical(sessionStorage.getItem('cs-vertical'));
    if (v) setLead(l => ({ ...l, vertical: v }));
  }, []);
  useEffect(() => () => { stopSpeaking(); setClock(null); live.current.demo.resetBookings(); }, []);

  const quiet = () => { stopSpeaking(); setSpeaking(false); setPaused(false); setRing(0); setDrawer(false); };
  const enterSandbox = (call = false) => { quiet(); setClock(null); setCalling(call); setTab('floor'); setPhase('sandbox'); window.scrollTo(0, 0); };
  const startTour = () => { quiet(); intro.current = true; setStage(0); setRun(r => r + 1); setPhase('tour'); };
  const go = (to: number) => { if (to >= chapters.length) return enterSandbox(); quiet(); intro.current = false; setStage(Math.max(0, to)); setRun(r => r + 1); };
  const skip = () => {
    unlockSpeech();
    if (phase !== 'tour') { demo.reset(); demo.update({ category: lead.vertical }); }
    enterSandbox();
  };

  // the sandbox: a clean sample day, with one person not yet arrived so a punch can be tried
  useEffect(() => {
    if (phase !== 'sandbox') return;
    const d = live.current.demo;
    setClock(null);
    d.resetBookings(); d.setView('simple'); d.setRole('owner'); d.setBranchId(d.catalog.branches[0].id);
    const count = d.profile.branches[0].therapists;
    if (count >= 2) d.setShift(`${d.catalog.branches[0].id}:${count - 1}`, { in: null });
  }, [phase, run]);

  /* the on-screen actions of each chapter, in the order of its cues */
  const act = (c: number, i: number) => {
    const d = live.current.demo;
    const br = d.catalog.branches[0], now = simNow(br), menu = d.catalog.menus[br.menu];
    const plain = menu.filter(m => m.id !== 'laser');
    const count = d.profile.branches[0].therapists;
    const scroll = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const unit = d.vocab.unit;
    const firstShift = Array.from({ length: count }, (_, k) => k).filter(k => shiftStart(k, count, br.openMin) < SECOND_SHIFT).slice(0, 5);

    if (c === 0) { // morning roster
      const k = firstShift[i];
      if (i === 5) setCaption('Branch GM alerted about the late arrival');
      else if (k !== undefined) {
        const isLate = firstShift.length > 1 && i === firstShift.length - 1;
        const at = isLate ? shiftStart(k, count, br.openMin) + LATE_AFTER + 14 : 586 + i * 5;
        setClock(at);
        punchIn(d, 0, k, at);
        setCaption(`${d.staff(k)} verified at ${timeText(at)}${isLate ? `: ${at - shiftStart(k, count, br.openMin)} min late` : ''}`);
      }
    }
    if (c === 1) { // guest self-booking and the 7-minute hold
      if (i === 0) { setBeat(1); setCaption(`Guest opens the ${d.tenant.brand.name} booking link`); }
      if (i === 1) { setBeat(2); setCaption('Guest picks a treatment: only fitting times are offered'); }
      if (i === 2) {
        const b = bookFirst(d, 0, menu[0].id, 'Guest (held)', HOLD_ID, now + 30, 'Booking link');
        if (b) { setBeat(3); setCaption(`${timeText(b.start)} held: ${unit} ${b.room} and ${d.staff(b.therapist)} reserved for 7:00`); }
      }
      if (i === 3) setCaption('Anyone else now sees that time as taken: no double-booking');
      if (i === 4) setCaption('If the guest does not finish, the hold expires and the time returns');
    }
    if (c === 2) setBeat(Math.min(i + 1, 4)); // concierge messages
    if (c === 3) { // floor, timers, buffers
      const run = d.bookings.find(b => b.branch === br.id && b.start <= now && b.end > now && b.id !== WA_ID) ?? d.bookings.find(b => b.branch === br.id && b.start <= now && b.end > now);
      if (i === 0 && run) { d.log(`Checked in: ${run.guest || 'guest'}, ${unit} ${run.room}`, now, 'Front Desk'); setCaption(`${run.guest || 'Guest'} checked in: ${unit} ${run.room} is in session`); }
      if (i === 1 && run) setCaption(`${unit} ${run.room}: live countdown until ${timeText(run.end)}`);
      if (i === 2 && run) {
        d.setBookings(list => list.map(b => (b.id === run.id ? { ...b, end: now } : b)));
        d.log(`Session ended: ${unit} ${run.room}, cleaning buffer started`, now, 'Front Desk');
        setCaption(`${unit} ${run.room} is in its 15-minute cleaning buffer`);
      }
      if (i === 3) {
        const b = bookFirst(d, 0, plain[0].id, 'Next guest', 'next', now, 'Front Desk');
        if (b) setCaption(`A rushed turnover is blocked: next guest placed at ${timeText(b.start)}`);
      }
    }
    if (c === 4) { // VIP reschedule and the audit trail
      if (i === 0) d.setBookings(list => list.map(b => (b.id === WA_ID ? { ...b, guest: 'Priya (VIP)' } : b)));
      if (i === 1) {
        for (const later of [120, 90, 60, 30]) { const done = editBooking(d, WA_ID, { later }, 'Front Desk', 'VIP guest asked for a later time'); if (done) { setCaption(done); break; } }
      }
      if (i === 2) { const done = editBooking(d, WA_ID, { other: true }, 'Front Desk', 'Guest prefers a different practitioner'); if (done) setCaption(done); }
      if (i === 3) { setCaption('Every edit is recorded: who, when and why'); scroll('audit'); }
    }
    if (c === 5) { // vertical deep dive
      if (d.vertical === 'clinic') {
        if (i === 0) {
          const laser = menu.find(m => m.id === 'laser')!, o = laser.options[0];
          const slot = findSlot(d.bookings, br, count, now - 15, o.duration, 'laser');
          if (slot.ok) d.setBookings(list => [...list, { id: 'laser-now', branch: br.id, room: slot.room, therapist: slot.therapist, guest: 'Aarav (laser)', serviceId: 'laser', service: laser.name, start: now - 15, end: now - 15 + o.duration, price: o.price }]);
          setCaption('Laser session in progress: machine and doctor locked together');
        }
        if (i === 1) { d.setOps({ consent: 1 }); d.log('Digital procedure consent signed by Aarav', now, 'Front Desk'); setCaption('Consent signed; patch test on file'); }
        if (i === 2) { d.setOps({ laser: 3, justDone: 1 }); d.log('Completed laser session 3 of 6 for Aarav', now, 'Doctor'); setCaption('Session 3 of 6 complete: next due in 28 days'); }
        if (i === 3) setCaption('Next visit scheduled automatically at the 28-day interval');
      }
      if (d.vertical === 'salon') {
        if (i === 0 && bookFirst(d, 0, 'haircut', 'Walk-in guest', 'walkin-t', now, 'Front Desk')) setCaption('Walk-in added to the chair queue');
        if (i === 1) { addOn(d, 'walkin-t', 'Bond repair treatment', 1200, 'Stylist'); setCaption('Add-on applied: bill updated'); }
        if (i === 2) setCaption('Retail sale credited to the stylist: commission updated');
      }
      if (d.vertical === 'spa') {
        if (i === 0) { const b = bookFirst(d, 0, 'couple', 'Couple (suite)', 'couple-t', now, 'Front Desk', 0, true); if (b) setCaption(`Couple suite: ${unit} ${b.room} with ${d.staff(b.therapist)} and ${d.staff(b.extra ?? 0)}`); }
        if (i === 1) { const b = bookFirst(d, 0, 'abhyanga', 'Abhyanga guest', 'prep-t', now, 'Front Desk', 15); if (b) setCaption(`Abhyanga ${timeText(b.start)}: 15 min oil-warming prep blocked`); }
        if (i === 2) { d.setOps({ credits: 6 }); d.log('Membership credit used by Meera (6 left)', now, 'Front Desk'); setCaption('Membership credit deducted: 6 of 10 left'); }
      }
    }
    if (c === 6) { // stock and laundry
      const done = d.bookings.filter(b => b.branch === br.id && b.end <= now).length;
      if (i === 0) setCaption(`${done} sessions finished: kits and oils deducted automatically`);
      if (i === 1) setCaption('Low-stock items are flagged for reorder');
      if (i === 2) { d.setWash(br.id, { washing: done, clean: 0 }); setCaption(`${done} soiled sets sent to the wash as one batch`); }
      if (i === 3) { d.setWash(br.id, { washing: 0, clean: done }); setCaption('Batch returned and marked clean'); }
    }
    if (c === 7) { // roles
      if (i === 0) { d.setRole('desk'); setCaption('Front Desk: floor only, revenue hidden'); }
      if (i === 1) { d.setRole('gm'); d.setView('pro'); setCaption('Branch GM: this centre and its staff'); }
      if (i === 2) { d.setRole('owner'); setCaption('Owner: every centre in one view'); }
      if (i === 3) scroll('audit');
    }
    if (c === 8) { // revenue intelligence
      if (i === 0) { d.setRole('owner'); d.setView('pro'); }
      if (i === 1) scroll('dashboard');
      if (i === 2) scroll('retention');
      if (i === 3) scroll('payroll');
    }
    if (c === 9) setBeat(i + 1);
  };

  /* one clock drives narration, actions and auto-advance, so Pause freezes all three together */
  useEffect(() => {
    if (phase !== 'tour') return;
    const d = live.current.demo, ch = chapters[stage];
    setClock(ch.clock);
    d.resetBookings(); d.setView(stage === 8 ? 'pro' : 'simple'); d.setRole(stage === 7 ? 'desk' : 'owner'); d.setBranchId(d.catalog.branches[0].id);
    if (stage === 0) for (let k = 0; k < d.profile.branches[0].therapists; k++) d.setShift(`${d.catalog.branches[0].id}:${k}`, { in: null });
    if (stage === 2 || stage === 4) d.setBookings(list => list.filter(b => b.id !== WA_ID || stage === 4));
    setCaption('Live sample day'); setBeat(0); setRing(0); setProg(0); setCap('');
    window.scrollTo(0, 0);
    track('stage_viewed', { stage: stage + 1, title: ch.title }, stage === chapters.length - 1);

    const ids = stage === 0 && intro.current ? ['welcome', ...ch.clips.map(x => x.id)] : ch.clips.map(x => x.id);
    const clips = ids.map(id => BY_ID[id].text);
    const lead = ids.length - 2; // the opening announcement, when there is one
    const readFor = readingMs(ch);
    const span = (chapterSeconds(ch) + (lead > 0 ? BY_ID.welcome.estimatedSec : 0)) * 1000; // the whole step, opening line included
    let total_ms = 0, clip = 0, clipMs = 0, elapsed = 0, gap = 0, cue = 0, breath = 0, voiced = false;
    let alive = true;

    const say = () => {
      const mine = clip;
      setLine(clips[mine]); setCap(captionAt(clips[mine], 0));
      clipMs = 0; breath = 0;
      voiced = !live.current.muted;
      if (!voiced) return;
      speak(clips[mine], setSpeaking, () => { if (alive && mine === clip) finished(); }, ids[mine]);
      if (clips[mine + 1]) prefetch(clips[mine + 1], ids[mine + 1]);
      else if (chapters[stage + 1]) prefetch(chapters[stage + 1].clips[0].text, chapters[stage + 1].clips[0].id); // the next step's opening line
    };
    const finished = () => { if (clip + 1 >= clips.length) clip++; else breath = clip < lead ? 600 : BREATH_MS; };
    say();

    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now(), dt = Math.min(1000, now - last);
      last = now;
      if (live.current.paused) return;
      clipMs += dt; total_ms += dt;
      setProg(Math.min(1, Math.round(total_ms / span * 200) / 200));
      if (clip < clips.length) { const span = live.current.muted ? Math.max(4000, readFor / 2) : Math.max(4000, BY_ID[ids[clip]].estimatedSec * 1000); setCap(captionAt(clips[clip], clipMs / span)); }
      if (clip >= lead) elapsed += dt; // the cues wait for the opening announcement
      while (clip >= lead && cue < ch.cues.length && elapsed >= ch.cues[cue]) act(stage, cue++);
      if (breath > 0) { breath -= dt; if (breath <= 0) { breath = 0; clip++; say(); } }
      else if (live.current.muted) {
        voiced = false;
        if (clip < lead && clipMs > 6000) { clip++; setLine(clips[clip]); setCap(captionAt(clips[clip], 0)); clipMs = 0; }
        else if (clip >= lead && clip < clips.length - 1 && elapsed > readFor / 2) { clip++; setLine(clips[clip]); setCap(captionAt(clips[clip], 0)); clipMs = 0; }
      } else if (clip < clips.length && !voiced) say();             // unmuted mid-chapter
      else if (clip < clips.length && clipMs > clipLimitMs(BY_ID[ids[clip]])) finished();
      const narrated = live.current.muted ? elapsed >= readFor : clip >= clips.length;
      if (!narrated || cue < ch.cues.length) { gap = 0; return; }
      gap += dt;
      setRing(Math.min(1, gap / GAP_MS));
      if (gap >= GAP_MS) {
        clearInterval(timer);
        if (stage + 1 >= chapters.length) enterSandbox(); else { intro.current = false; setStage(stage + 1); }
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
    if (!jarvis.muted) speak(WELCOME, setSpeaking, undefined, 'onboard');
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

  const pad = (n: number) => String(n).padStart(2, '0');
  const touring = phase === 'tour';
  const shown: Tab | null = touring ? current.tab : tab;
  const tabs = tabsFor(demo.vertical);
  const left = remainingSeconds(chapters, stage);
  const brand = demo.tenant.brand.name;

  return (
    <>
    <div className={'os' + (phase === 'sleep' ? ' sleeping' : '')}>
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
          <section className={'stage enter' + (ring >= 0.5 ? ' leaving' : '')} key={`${stage}-${run}`} aria-labelledby="stage-title">
            <header>
              <p className="eyebrow"><i className={'live' + (paused ? ' off' : '')} aria-hidden="true" />{brand} • {pad(current.n)} / {chapters.length} • {minutesText(left)} left</p>
              <h2 id="stage-title">{current.title}</h2>
              <span className="chip">{current.status}</span>
              <div className="voice-line" aria-live="polite" aria-label={line}>
                <span className={'wave' + (speaking ? ' on' : '')} aria-hidden="true"><i /><i /><i /><i /><i /></span>
                <p>{cap || line}</p>
              </div>
            </header>
            {shown === 'team' && <><Team compact /><AuditLog /></>}
            {shown === 'booking' && <div className="duo"><GuestBooking step={Math.max(1, beat)} frozen={paused} /><Scheduler compact caption={caption} /></div>}
            {shown === 'concierge' && <div className="duo"><WhatsApp step={beat} /><Scheduler compact caption={beat >= 4 ? 'Confirmed on the grid by the concierge' : 'Live sample day'} /></div>}
            {shown === 'floor' && <Scheduler compact caption={caption} />}
            {shown === 'audit' && <><Scheduler compact caption={caption} /><AuditLog /></>}
            {shown === 'ops' && <><OpsPanel v={demo.vertical} compact /><Scheduler compact caption={caption} /></>}
            {shown === 'stock' && <Inventory compact />}
            {shown === 'roles' && <Dashboard compact />}
            {shown === 'intel' && <Dashboard />}
            {shown === 'handover' && (
              <div className="panel handoff">
                <h4>{brand} is ready</h4>
                <p className={beat >= 1 ? '' : 'muted-note'}>{beat >= 1 ? '✔' : '○'} <code>tenant.json</code> and <code>catalog.json</code> prepared: {demo.catalog.branches.length} {demo.vocab.centres}, {demo.catalog.menus[demo.catalog.branches[0].menu].length} treatments, prices in ₹.</p>
                <ol>
                  <li className={beat >= 2 ? '' : 'muted-note'}><b>Confirm</b> your centres, team and menu.</li>
                  <li className={beat >= 3 ? '' : 'muted-note'}><b>Connect</b> your team, devices and WhatsApp number.</li>
                  <li className={beat >= 4 ? '' : 'muted-note'}><b>Go live</b>: deployment takes 48 to 96 hours, depending on the features and customisations requested.</li>
                </ol>
                <button type="button" className="btn primary" onClick={() => enterSandbox(true)}>Book Your 15-Minute Site Visit &amp; Final Q&amp;A</button>
                <button type="button" className="btn" onClick={() => enterSandbox()}>Open my console</button>
                <p className="muted-note">Prefer to talk now? <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a></p>
                <ContactActions message={`Hello Cognitive Systems, I have just seen the walkthrough for ${brand} and would like to book a site visit.`} />
              </div>
            )}
          </section>
        )}

        {phase === 'sandbox' && (
          <section className="stage enter" aria-labelledby="sandbox-title" onClickCapture={() => { if (!used.current) { used.current = true; track('sandbox_used'); } }}>
            <div className="sandbox-bar">
              <h2 id="sandbox-title">{brand}: Interactive Sandbox</h2>
              <span>Explore freely, or</span>
              <button type="button" onClick={startTour}>Replay Guided Tour</button>
              <button type="button" className="btn primary" aria-expanded={calling} onClick={() => setCalling(!calling)}>Book Your 15-Minute Site Visit &amp; Final Q&amp;A</button>
            </div>
            {calling && <Handover lead={lead} setLead={setLead} />}
            <div className="tabs console-tabs" role="group" aria-label="Console sections">
              {tabs.map(([id, label]) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}
            </div>
            {tab === 'floor' && <><Scheduler /><AuditLog /></>}
            {tab === 'booking' && <div className="duo"><GuestBooking /><Scheduler compact caption="Held and confirmed bookings appear here" /></div>}
            {tab === 'ops' && <><OpsPanel v={demo.vertical} /><Scheduler compact caption="Changes appear here" /></>}
            {tab === 'team' && <Team />}
            {tab === 'concierge' && <div className="duo"><WhatsApp /><Scheduler compact caption="Concierge changes appear here" /></div>}
            {tab === 'stock' && <Inventory />}
            {tab === 'intel' && <Dashboard />}
          </section>
        )}
      </main>

      {phase !== 'sleep' && (
        <footer className="controls">
          {touring && <div className="progress" aria-hidden="true"><i style={{ transform: `scaleX(${(stage + prog) / chapters.length})` }} /></div>}
          <div className="voice">
            <span className={'wave' + (speaking ? ' on' : '')} aria-hidden="true"><i /><i /><i /><i /><i /></span>
            {jarvis.hasVoice ? <button type="button" onClick={toggleMute}>{jarvis.muted ? 'Unmute' : 'Mute'}</button> : <span>Text only</span>}
          </div>
          {touring && <>
            <button type="button" className="chapters-btn" aria-haspopup="dialog" aria-expanded={drawer} onClick={() => setDrawer(true)}>
              {pad(current.n)} / {chapters.length}<span className="pill-title"> • {current.title}</span> • <span className="remaining">{minutesText(left)} left</span> ▾
            </button>
            <div className="steps">
              <button type="button" className="icon" aria-label="Previous step" title="Previous step" onClick={() => { if (stage) go(stage - 1); else { quiet(); setPhase('card'); } }}>
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
              <button type="button" className="icon" onClick={togglePause} aria-pressed={paused} aria-label={paused ? 'Play' : 'Pause'} title={paused ? 'Play' : 'Pause'}>
                {paused
                  ? <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor" /></svg>
                  : <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M8 5h3v14H8zM13 5h3v14h-3z" fill="currentColor" /></svg>}
              </button>
              <button type="button" className="icon" aria-label="Next step" title="Next step" onClick={() => go(stage + 1)}>
                <span className="ring" style={{ ['--p' as string]: ring }} aria-hidden="true" />
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
            </div>
            <button type="button" className="subtle skip-main" onClick={skip}>Skip Tour &amp; Try Console Now</button>
          </>}
        </footer>
      )}

      {touring && drawer && (
        <div className="drawer" role="dialog" aria-modal="true" aria-label="Tour steps" onClick={() => setDrawer(false)}>
          <div onClick={e => e.stopPropagation()}>
            <div className="row"><b>Jump to a step</b> <span className="remaining">about {minutesText(total).replace('about ', '')} in all</span></div>
            <ol>
              {chapters.map((ch, i) => (
                <li key={ch.n}><button type="button" aria-current={i === stage ? 'step' : undefined} onClick={() => go(i)}>
                  <b>{pad(ch.n)}</b><span>{ch.title}</span><small>{i < stage ? 'seen' : `${Math.max(1, Math.round(remainingSeconds(chapters, i) / 60))} min left`}</small>
                </button></li>
              ))}
            </ol>
            <button type="button" className="btn" onClick={() => setDrawer(false)}>Close</button>
            <button type="button" className="btn primary" onClick={skip}>Skip Tour &amp; Try Console Now</button>
          </div>
        </div>
      )}
    </div>
    {phase === 'sleep' && <Overview />}
    </>
  );
}

function Onboard({ lead, setLead, speaking, launch, skip }: { lead: Lead; setLead: (l: Lead) => void; speaking: boolean; launch: (tailored: boolean) => void; skip: () => void }) {
  const founder = useFounder();
  const [trap, setTrap] = useState('');
  const set = (patch: Partial<Lead>) => setLead({ ...lead, ...patch });
  const v = VOCAB[lead.vertical];
  const minutes = estimateSeconds(buildChapters(lead.vertical));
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
        <p className="fine">A guided presentation of {minutesText(minutes)}, skippable at any point.</p>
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
  const body = payload(lead, profile, 'Site visit and final Q&A requested from the sandbox.');
  const set = (patch: Partial<Lead>) => setLead({ ...lead, ...patch });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (trap) return;
    setState('sending');
    const r = await requestCall(crmLead(lead, profile), body, 'Site visit requested from the sandbox.');
    setState(r === 'sent' ? 'sent' : r);
  };

  if (state === 'sent') return <div className="panel" role="status"><h4>Request received</h4><p>Your details and configuration were delivered. We will contact you to arrange the site visit.</p></div>;
  return (
    <form className="panel call" onSubmit={submit}>
      <label>Your name<input required value={lead.name} onChange={e => set({ name: e.target.value })} maxLength={80} autoComplete="name" /></label>
      <label>WhatsApp number (+91) or work email
        <input required value={lead.contact} onChange={e => set({ contact: e.target.value })} maxLength={200} ref={el => el?.setCustomValidity(contactError(lead.contact.trim()))} />
      </label>
      <label className="hp" aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value={trap} onChange={e => setTrap(e.target.value)} /></label>
      <label className="check"><input type="checkbox" required checked={lead.consent} onChange={e => set({ consent: e.target.checked })} /><span>I agree to be contacted about this request (<Link to="/privacy">privacy draft</Link>).</span></label>
      <button type="submit" className="btn primary" disabled={state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Confirm Site Visit'}</button>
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
