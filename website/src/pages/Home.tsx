import { HeroBar } from '../jarvis/Jarvis.tsx';
import { Link } from '../router.tsx';
import { Customise } from '../previews/Customise.tsx';
import { Scheduler } from '../previews/Scheduler.tsx';
import { WhatsApp } from '../previews/WhatsApp.tsx';
import { Dashboard } from '../previews/Dashboard.tsx';
import { Inventory } from '../previews/Inventory.tsx';
import { MODULES, statusClass } from '../modules.ts';
import { Cta } from './shared.tsx';

const PROBLEMS = [
  ['Fragmented tools', 'A diary for bookings, a sheet for revenue, another app for messages. Nothing agrees, and someone re-types it all.', 'One record per booking, shared by every screen.'],
  ['Missed WhatsApp leads', 'Guests message while the desk is busy or closed, then book elsewhere.', 'A concierge that answers against the live schedule.'],
  ['Blind multi-branch capacity', 'One centre turns guests away while another has empty rooms, and nobody sees it until later.', 'Utilisation for every branch, side by side.'],
];
const BENEFITS = [
  ['Every branch in one view', 'Compare centres without calling each manager.'],
  ['Each centre keeps its own rules', 'Separate hours, room counts and service menus under one brand.'],
  ['Controlled access', 'Owner and manager actions are kept apart from front-desk work.'],
  ['Your brand, not ours', 'Guests book on pages with your name and colours.'],
];

export function Home() {
  return (
    <>
      <section className="hero">
        <div className="wrap">
          <p className="eyebrow">The intelligence layer powering modern wellness businesses.</p>
          <h1>One Platform. Every Centre. Complete Operational Intelligence.</h1>
          <p className="lead">Cognitive Systems brings scheduling, business intelligence, inventory, customer retention and financial operations into one connected platform.</p>
          <div className="row">
            <Link to="/contact" className="btn primary">Book a Live Demo</Link>
            <Link to="/platform" className="btn ghost">Explore Platform</Link>
          </div>
          <HeroBar />
        </div>
      </section>

      <section className="section soft">
        <div className="wrap">
          <h2>Try it with your business</h2>
          <p className="intro">These previews are interactive and run on sample bookings in your browser. Nothing is saved to a server.</p>
          <Customise />
          <div className="suite"><Scheduler /><WhatsApp /></div>
          <Dashboard />
          <Inventory />
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <h2>Problems we remove</h2>
          <div className="cards three">{PROBLEMS.map(([t, p, f]) => <article key={t}><h3>{t}</h3><p>{p}</p><p className="fix">{f}</p></article>)}</div>
        </div>
      </section>

      <section className="section soft">
        <div className="wrap">
          <h2>One ecosystem, six modules</h2>
          <div className="cards three">
            {MODULES.map(m => (
              <article key={m.id}>
                <span className={'badge ' + statusClass(m.status)}>{m.status}</span>
                <h3>{m.name}</h3><p>{m.short}</p>
                <Link to={'/platform#' + m.id}>Details →</Link>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <h2>Control for owners of more than one centre</h2>
          <div className="cards four">{BENEFITS.map(([t, p]) => <article key={t}><h3>{t}</h3><p>{p}</p></article>)}</div>
        </div>
      </section>
      <Cta />
    </>
  );
}
