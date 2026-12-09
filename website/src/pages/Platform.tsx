import { MODULES, statusClass } from '../modules.ts';
import { Link } from '../router.tsx';
import { Cta, PageHead } from './shared.tsx';
import { Compare, Faq, Pricing } from './PlatformExtras.tsx';

const PREVIEW: Record<string, string> = { scheduler: 'scheduler', 'dashboard-simple': 'dashboard', 'dashboard-pro': 'dashboard', concierge: 'whatsapp', inventory: 'inventory', finance: 'inventory' };

export function Platform() {
  return (
    <>
      <PageHead title="The platform" text="Six modules that share one set of branches, services and bookings." />
      <section className="section">
        <div className="wrap">
          {MODULES.map((m, i) => (
            <article className="module" id={m.id} key={m.id}>
              <header>
                <span className={'badge ' + statusClass(m.status)}>{m.status}</span>
                <h2>{i + 1}. {m.name}</h2>
                <Link to={'/explore#' + PREVIEW[m.id]}>Try the preview →</Link>
              </header>
              <dl>
                <div><dt>What it does</dt><dd>{m.does}</dd></div>
                <div><dt>Problem solved</dt><dd>{m.problem}</dd></div>
                <div><dt>Who benefits</dt><dd>{m.who}</dd></div>
                <div><dt>How it connects</dt><dd>{m.connects}</dd></div>
              </dl>
            </article>
          ))}
        </div>
      </section>
      <Compare />
      <Pricing />
      <Faq />
      <Cta />
    </>
  );
}
