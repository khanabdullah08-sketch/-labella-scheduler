import { Link } from '../router.tsx';
import { CONTACT_EMAIL, CONTACT_PHONE, PHONE_TEL, whatsappLink } from '../site.ts';

export const NAV: [string, string][] = [['/platform', 'Platform'], ['/spas', 'Spas'], ['/salons', 'Salons'], ['/clinics', 'Clinics'], ['/solutions', 'Solutions'], ['/platform#pricing', 'Pricing'], ['/security', 'Security'], ['/about', 'About']];

export function Cta({ title = 'See it running with your own branches.' }: { title?: string }) {
  return (
    <section className="cta">
      <div className="wrap">
        <h2>{title}</h2>
        <p>Set up your business with Jarvis, then send us that exact setup with your demo request.</p>
        <Link to="/contact" className="btn primary">Book a Live Demo</Link>
      </div>
    </section>
  );
}
export function PageHead({ title, text }: { title: string; text: string }) {
  return <section className="page-head"><div className="wrap"><h1>{title}</h1><p>{text}</p></div></section>;
}

/** Number, one-tap call and one-tap WhatsApp. */
export function ContactActions({ message, className = '' }: { message?: string; className?: string }) {
  return (
    <div className={'contact-actions ' + className}>
      <span className="phone">{CONTACT_PHONE}</span>
      <a className="btn" href={PHONE_TEL}>Call</a>
      <a className="btn wa" href={whatsappLink(message)} target="_blank" rel="noopener noreferrer">WhatsApp</a>
    </div>
  );
}

export function SiteFooter() {
  return (
    <footer className="foot">
      <div className="wrap">
        <div><strong>Cognitive Systems</strong><p>The intelligence layer powering modern wellness businesses.</p><p>New Delhi, India · <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a></p><ContactActions className="on-dark" /></div>
        <nav aria-label="Footer">
          {NAV.map(([to, label]) => <Link key={to} to={to}>{label}</Link>)}
          <Link to="/contact">Book a demo</Link>
          <Link to="/privacy">Privacy</Link>
          <Link to="/terms">Terms</Link>
        </nav>
      </div>
    </footer>
  );
}
