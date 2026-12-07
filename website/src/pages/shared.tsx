import { Link } from '../router.tsx';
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
