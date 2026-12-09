import { useEffect, useState } from 'react';
import { DemoTenantProvider } from './demo/DemoTenantContext.tsx';
import { Dock, JarvisProvider } from './jarvis/Jarvis.tsx';
import { Link, Router, useRouter } from './router.tsx';
import { META } from './meta.ts';
import { Home } from './pages/Home.tsx';
import { Walkthrough } from './pages/Walkthrough.tsx';
import { Platform } from './pages/Platform.tsx';
import { Solutions } from './pages/Solutions.tsx';
import { About, NotFound, Privacy, Terms } from './pages/Static.tsx';
import { Contact } from './pages/Contact.tsx';
import { Clinics, Salons, Spas } from './pages/Vertical.tsx';
import { Crm } from './pages/Crm.tsx';

const PAGES: Record<string, () => React.JSX.Element> = { '/explore': Home, '/platform': Platform, '/solutions': Solutions, '/about': About, '/contact': Contact, '/spas': Spas, '/salons': Salons, '/clinics': Clinics, '/crm': Crm, '/privacy': Privacy, '/terms': Terms };
const NAV: [string, string][] = [['/platform', 'Platform'], ['/spas', 'Spas'], ['/salons', 'Salons'], ['/clinics', 'Clinics'], ['/solutions', 'Solutions'], ['/about', 'About']];

function Shell() {
  const { path } = useRouter();
  const [menu, setMenu] = useState(false);
  const Page = PAGES[path] ?? NotFound;
  useEffect(() => { document.title = (META[path] ?? META['/404']).title; setMenu(false); }, [path]);
  // where this visit came from, kept for the CRM: a campaign tag, else the page it began on
  useEffect(() => {
    try { if (!sessionStorage.getItem('cs-source')) sessionStorage.setItem('cs-source', (new URLSearchParams(location.search).get('utm_campaign') || `organic:${path}`).slice(0, 100)); } catch { /* storage blocked */ }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (path === '/') return <Walkthrough />; // full-viewport: no site header, footer or dock
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <div className="wrap">
          <Link to="/" className="logo"><span className="dot" /> Cognitive Systems</Link>
          <button type="button" className="burger" aria-expanded={menu} onClick={() => setMenu(!menu)}>Menu</button>
          <nav className={menu ? 'open' : ''}>
            {NAV.map(([to, label]) => <Link key={to} to={to} onClick={() => setMenu(false)}>{label}</Link>)}
            <Link to="/contact" className="btn primary" onClick={() => setMenu(false)}>Book a Live Demo</Link>
          </nav>
        </div>
      </header>
      <main id="main"><Page /></main>
      <footer className="foot">
        <div className="wrap">
          <div><strong>Cognitive Systems</strong><p>The intelligence layer powering modern wellness businesses.</p></div>
          <nav>
            {NAV.map(([to, label]) => <Link key={to} to={to}>{label}</Link>)}
            <Link to="/contact">Book a demo</Link>
            <Link to="/privacy">Privacy (draft)</Link>
            <Link to="/terms">Terms (draft)</Link>
          </nav>
        </div>
      </footer>
      {path !== '/crm' && <Dock />}
    </>
  );
}

export function App({ path }: { path: string }) {
  return (
    <Router initial={path}>
      <DemoTenantProvider>
        <JarvisProvider><Shell /></JarvisProvider>
      </DemoTenantProvider>
    </Router>
  );
}
