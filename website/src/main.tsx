import { createRoot, hydrateRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';

const el = document.getElementById('root')!;
const app = <App path={location.pathname} />;
// hydrate only HTML that was pre-rendered for this route (dev and `vite preview` may serve another page's)
const route = location.pathname.replace(/\/+$/, '') || '/';
if (el.dataset.route === route || el.dataset.route === '/404') hydrateRoot(el, app);
else createRoot(el).render(app);
if (location.hash) setTimeout(() => document.getElementById(location.hash.slice(1))?.scrollIntoView(), 60);
