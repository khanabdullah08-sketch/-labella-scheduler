import { Link } from '../router.tsx';
import { CONTACT_EMAIL } from '../site.ts';
import { Cta, PageHead } from './shared.tsx';

/* Each block says what is true today. Items that are previews in the product are labelled as such. */
const BLOCKS: { id: string; title: string; status: string; cls: string; points: string[] }[] = [
  { id: 'residency', title: 'Data residency', status: 'South Asia', cls: 'live', points: [
    'Customer data is hosted on cloud infrastructure in South Asia (Mumbai), so booking, guest and staff records stay in the region your business operates in.',
    'Backups stay with the same provider and region. If your group needs a different arrangement, we agree it in writing before set-up.',
  ] },
  { id: 'encryption', title: 'Encryption', status: 'In transit and at rest', cls: 'live', points: [
    'Every connection to the website, the console and our APIs uses TLS.',
    'Databases and backups are encrypted at rest by the hosting provider.',
    'Secret keys live only on the server. They are never shipped to a browser.',
  ] },
  { id: 'access', title: 'Role-based access', status: 'Owner · Branch GM · Front Desk', cls: 'live', points: [
    'Owner: every centre, revenue, payroll and settings.',
    'Branch general manager: their own centre, its team and its targets.',
    'Front desk: today’s floor and bookings, with no revenue figures.',
    'Each person gets only the tools their job needs, so junior staff never see what the business earns.',
  ] },
  { id: 'audit', title: 'Booking edit audit trail', status: 'Preview', cls: 'rollout', points: [
    'Every move, cancellation or practitioner change is designed to record who did it, when, and the reason given.',
    'The audit log appears in the guided demo as a preview, and is being brought into the production console.',
  ] },
  { id: 'biometric', title: 'Biometric data handling', status: 'Hardware-ready preview', cls: 'rollout', points: [
    'The fingerprint attendance integration is designed for template-only sync: the terminal verifies a person and sends us the result and the time.',
    'We do not store raw fingerprint images. No biometric data is used for anything other than attendance.',
    'The integration is a hardware-ready preview. We confirm the exact data flow in writing with each customer before a terminal goes live.',
  ] },
];

export function Security() {
  return (
    <>
      <PageHead title="Security & data protection" text="Your guests’ details and your business numbers deserve careful handling. This is how we treat them." />
      <section className="section">
        <div className="wrap">
          <div className="cards two">
            {BLOCKS.map(b => (
              <article className="card sec" id={b.id} key={b.id}>
                <span className={'badge ' + b.cls}>{b.status}</span>
                <h2>{b.title}</h2>
                <ul>{b.points.map(p => <li key={p}>{p}</li>)}</ul>
              </article>
            ))}
          </div>
          <div className="prose sec-foot">
            <h2>Questions from your security or legal team</h2>
            <p>Write to <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> and we will answer in writing. Read how we handle information collected on this website in our <Link to="/privacy">privacy policy</Link>.</p>
          </div>
        </div>
      </section>
      <Cta title="Walk through the platform with your security team." />
    </>
  );
}
