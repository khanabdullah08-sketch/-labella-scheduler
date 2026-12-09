import type { ReactNode } from 'react';
import { Link } from '../router.tsx';

const ROWS: [string, string, string][] = [
  ['Double-booking prevention', 'Found out at the desk, when two guests arrive for the same room.', 'A time is offered only when the room, the practitioner and the machine are all free, and a chosen slot is held for 7 minutes.'],
  ['After-hours enquiries', 'Messages wait until someone opens the phone in the morning.', 'The WhatsApp concierge replies at once with your address, map pin and menu, and checks the live schedule before offering a time. (Active Rollout)'],
  ['Staff attendance', 'A paper register, chased and totalled at month end.', 'Fingerprint punches show on the roster and unlock each person’s column on the scheduler. (Hardware-ready preview)'],
  ['Multi-branch visibility', 'Phone calls and a spreadsheet per centre, merged by hand.', 'One owner view across every centre: bookings, utilisation and revenue in ₹ side by side.'],
  ['Who changed a booking', 'Nobody knows; the diary has been crossed out.', 'Each edit is designed to record who, when and why. (Preview)'],
];

export function Compare() {
  return (
    <section className="section soft" id="compare" aria-labelledby="compare-h">
      <div className="wrap">
        <h2 id="compare-h">Paper diaries &amp; spreadsheets vs. Cognitive Systems</h2>
        <div className="table-scroll">
          <table className="compare">
            <thead><tr><th scope="col">What matters</th><th scope="col">Paper diary or spreadsheet</th><th scope="col">Cognitive Systems</th></tr></thead>
            <tbody>{ROWS.map(([a, b, c]) => <tr key={a}><th scope="row">{a}</th><td>{b}</td><td>{c}</td></tr>)}</tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

const TIERS: [string, string, string][] = [
  ['1 centre', 'One location, everything included.', 'A single per-centre monthly price.'],
  ['2–4 centres', 'A growing group with shared branding and rules.', 'Volume pricing, agreed per centre.'],
  ['5+ centres', 'Chains and franchises.', 'Chain pricing, agreed per centre.'],
];

export function Pricing() {
  return (
    <section className="section" id="pricing" aria-labelledby="pricing-h">
      <div className="wrap">
        <h2 id="pricing-h">How pricing works</h2>
        <p className="lede">Simple and predictable: one monthly price per centre. You see the number before you commit, and it does not move with how busy you are.</p>
        <div className="cards three">
          {TIERS.map(([t, d, p]) => <article className="card tier" key={t}><h3>{t}</h3><p>{d}</p><p><b>{p}</b></p><p className="muted-note">Quoted after your demo.</p></article>)}
        </div>
        <ul className="ticks">
          <li><b>Per-centre, per-month SaaS.</b> No per-user or per-booking fees to model.</li>
          <li><b>No commission on bookings.</b> Every booking, online or at the desk, is yours in full.</li>
          <li><b>Tailored set-up and onboarding.</b> Your centres, team and menu are configured for you. Deployment takes 48 to 96 hours, depending on the features and customisations requested.</li>
          <li><b>Volume tiers</b> for 2–4 centres and for chains of 5 or more.</li>
        </ul>
        <Link to="/contact" className="btn primary">Get a quote with your demo</Link>
      </div>
    </section>
  );
}

const FAQ: [string, ReactNode][] = [
  ['What is live today?', 'Live: the Smart Scheduler with room and practitioner pairing, and the Simple and Pro business dashboards.'],
  ['What does “Active Rollout” mean?', 'The AI WhatsApp concierge is being rolled out to customers now. It works end to end, and availability depends on your WhatsApp number being connected.'],
  ['What is on the roadmap?', 'Inventory and linen tracking, payroll and commission runs, and the accountant (GST-ready) export are in development. We do not sell them as available until they are.'],
  ['What are “preview” items?', 'Some features, such as the audit trail, fingerprint attendance and couple-suite pairing, are shown in the guided demo as previews so you can judge the idea. We say plainly which ones are not in the production console yet.'],
  ['Do you charge commission on bookings?', 'No. Pricing is a per-centre monthly fee. See how pricing works above.'],
  ['How long does set-up take?', 'Deployment takes 48 to 96 hours, depending on the features and customisations requested.'],
  ['Where is my data kept?', <>On infrastructure in South Asia (Mumbai), encrypted in transit and at rest. See <Link key="s" to="/security">Security</Link>.</>],
];

export function Faq() {
  return (
    <section className="section soft" id="faq" aria-labelledby="faq-h">
      <div className="wrap prose">
        <h2 id="faq-h">Frequently asked questions</h2>
        {FAQ.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
      </div>
    </section>
  );
}
