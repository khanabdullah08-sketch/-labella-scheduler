import { createContext, useContext, useEffect, useState, type AnchorHTMLAttributes, type ReactNode } from 'react';

const Ctx = createContext<{ path: string; navigate: (to: string) => void }>({ path: '/', navigate: () => {} });
const norm = (p: string) => p.replace(/\/+$/, '') || '/';

export function scrollToId(id: string) {
  // wait for a freshly navigated page to render
  setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
}

export function Router({ initial, children }: { initial: string; children: ReactNode }) {
  const [path, setPath] = useState(norm(initial));
  useEffect(() => {
    const pop = () => setPath(norm(location.pathname));
    addEventListener('popstate', pop);
    return () => removeEventListener('popstate', pop);
  }, []);
  const navigate = (to: string) => {
    const [p, hash] = to.split('#');
    const route = norm(p.split('?')[0]); // the query string stays in the address bar, not in the route
    if (route !== path || p.includes('?')) { history.pushState(null, '', to); setPath(route); if (!hash) scrollTo(0, 0); }
    if (hash) scrollToId(hash);
  };
  return <Ctx.Provider value={{ path, navigate }}>{children}</Ctx.Provider>;
}
export const useRouter = () => useContext(Ctx);

export function Link({ to, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  const { path, navigate } = useRouter();
  return (
    <a {...rest} href={to} aria-current={path === to ? 'page' : undefined}
      onClick={e => {
        onClick?.(e);
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault(); navigate(to);
      }} />
  );
}
