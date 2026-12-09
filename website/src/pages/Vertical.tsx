import { useEffect } from 'react';
import { MENUS, VOCAB, type Vertical as V } from '../demo/tenant.ts';
import { inr } from '../demo/schedule.ts';
import { LANDING } from '../verticals.ts';
import { Link } from '../router.tsx';
import { PageHead } from './shared.tsx';

export function VerticalPage({ vertical }: { vertical: V }) {
  const l = LANDING[vertical], v = VOCAB[vertical];
  // the walkthrough on "/" starts with this business type already chosen
  useEffect(() => { try { sessionStorage.setItem('cs-vertical', vertical); } catch { /* storage blocked */ } }, [vertical]);
  return (
    <>
      <PageHead title={l.h1} text={`${l.name}. ${l.lead}`} />
      <section className="section">
        <div className="wrap">
          <div className="row start">
            <Link to={`/?vertical=${vertical}`} className="btn primary">Try the guided walkthrough</Link>
            <Link to="/contact" className="btn">Book a Live Demo</Link>
          </div>
          <h2 className="gap">What gets in the way today</h2>
          <ul className="cards three">
            {l.pains.map(p => <li key={p.title}><span className="chip dark">{p.status}</span><h3>{p.title}</h3><p>{p.text}</p></li>)}
          </ul>
        </div>
      </section>
      <section className="section soft">
        <div className="wrap">
          <h2>How a day runs</h2>
          <p className="intro">{l.words} The walkthrough sets all of this up with your business name and number of {v.centres}.</p>
          <ol className="cards four">{l.steps.map(([t, p]) => <li key={t}><h3>{t}</h3><p>{p}</p></li>)}</ol>
        </div>
      </section>
      <section className="section">
        <div className="wrap">
          <h2>A sample menu, priced in rupees</h2>
          <p className="intro">Placeholders you adjust during set-up.</p>
          <ul className="menu-list">{MENUS[vertical].map(s => <li key={s.id}><b>{s.name}</b><span>{s.options[0].duration} min</span><strong>{inr(s.options[0].price)}</strong><p>{s.desc}</p></li>)}</ul>
        </div>
      </section>
      <section className="cta">
        <div className="wrap">
          <h2>See it with your own {v.centres}.</h2>
          <p>A short, narrated walkthrough built from your business name. Skip it at any point and try the console yourself.</p>
          <Link to={`/?vertical=${vertical}`} className="btn primary">Try the guided walkthrough</Link>
        </div>
      </section>
    </>
  );
}
export const Spas = () => <VerticalPage vertical="spa" />;
export const Salons = () => <VerticalPage vertical="salon" />;
export const Clinics = () => <VerticalPage vertical="clinic" />;
