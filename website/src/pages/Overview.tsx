import { MODULES, statusClass } from '../modules.ts';
import { Link } from '../router.tsx';
import { SiteFooter } from './shared.tsx';

/* Crawlable product overview below the full-screen Jarvis entry. Shown only while the entry screen is waiting. */
export function Overview() {
  return (
    <div className="overview">
      <section className="section" aria-labelledby="ov-h">
        <div className="wrap">
          <h2 id="ov-h">The operating system for spas, salons and clinics</h2>
          <p className="lede">Cognitive Systems connects scheduling, staff attendance, a WhatsApp concierge and owner dashboards, so every centre in your business runs from one set of bookings. Prices are in ₹, and every module is labelled Live, Active Rollout or Roadmap.</p>
          <div className="cards three">
            {MODULES.map(m => (
              <article className="card" key={m.id}>
                <span className={'badge ' + statusClass(m.status)}>{m.status}</span>
                <h3>{m.name}</h3>
                <p>{m.short}</p>
              </article>
            ))}
          </div>
          <p><Link to="/platform">See every module in detail →</Link></p>
        </div>
      </section>
      <section className="section soft" aria-labelledby="ov-v">
        <div className="wrap">
          <h2 id="ov-v">Built for the way your business runs</h2>
          <div className="cards three">
            <article className="card"><h3><Link to="/spas">Spas &amp; wellness centres</Link></h3><p>Room and therapist pairing, couple suites, cleaning gaps and membership credits.</p></article>
            <article className="card"><h3><Link to="/salons">Salons &amp; salon chains</Link></h3><p>A chair queue for appointments and walk-ins, add-ons and stylist commission.</p></article>
            <article className="card"><h3><Link to="/clinics">Aesthetic &amp; skin clinics</Link></h3><p>Multi-session courses, laser and doctor allocation, and digital consent.</p></article>
          </div>
        </div>
      </section>
      <section className="section" aria-labelledby="ov-t">
        <div className="wrap">
          <h2 id="ov-t">Predictable pricing, careful with your data</h2>
          <p className="lede">One monthly price per centre, no commission on bookings, and set-up in 48 to 96 hours. Your data is hosted in South Asia and protected with role-based access.</p>
          <p className="row-links"><Link to="/platform#pricing" className="btn">How pricing works</Link> <Link to="/security" className="btn">Security</Link> <Link to="/contact" className="btn primary">Book a Live Demo</Link> <Link to="/explore" className="btn">Explore the product</Link></p>
        </div>
      </section>
      <SiteFooter />
    </div>
  );
}
