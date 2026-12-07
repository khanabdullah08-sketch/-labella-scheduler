import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { DEFAULT_PROFILE, buildCatalog, buildTenant, sanitizeProfile, type Catalog, type Profile, type Tenant } from './tenant.ts';
import { sampleDay, type Booking } from './schedule.ts';

interface Demo {
  profile: Profile; tenant: Tenant; catalog: Catalog; customised: boolean;
  update: (patch: Partial<Profile>) => void; reset: () => void; resetBookings: () => void;
  bookings: Booking[]; setBookings: (fn: (list: Booking[]) => Booking[]) => void;
  branchId: string; setBranchId: (id: string) => void;
  view: 'simple' | 'pro'; setView: (v: 'simple' | 'pro') => void;
  highlight: string; setHighlight: (id: string) => void;
}
const Ctx = createContext<Demo | null>(null);
const KEY = 'cs-demo-profile';

export function DemoTenantProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState(DEFAULT_PROFILE);
  const [customised, setCustomised] = useState(false);
  const [branch, setBranchId] = useState('');
  const [view, setView] = useState<'simple' | 'pro'>('simple');
  const [highlight, setHighlight] = useState('');
  const [edits, setEdits] = useState<{ base: Booking[]; list: Booking[] } | null>(null);

  // restored after mount so the pre-rendered HTML and the first client render match
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(KEY);
      if (saved) { setProfile(sanitizeProfile(JSON.parse(saved))); setCustomised(true); }
    } catch { /* storage blocked: keep the default */ }
  }, []);

  const update = useCallback((patch: Partial<Profile>) => {
    setProfile(prev => {
      const next = sanitizeProfile({ ...prev, ...patch });
      try { sessionStorage.setItem(KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
    setCustomised(true);
  }, []);
  const reset = useCallback(() => {
    try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
    setProfile(DEFAULT_PROFILE); setCustomised(false); setEdits(null);
  }, []);

  const tenant = useMemo(() => buildTenant(profile), [profile]);
  const catalog = useMemo(() => buildCatalog(profile), [profile]);
  const base = useMemo(() => sampleDay(catalog, profile), [catalog, profile]);
  const bookings = edits && edits.base === base ? edits.list : base;
  const setBookings = useCallback((fn: (l: Booking[]) => Booking[]) =>
    setEdits(prev => ({ base, list: fn(prev && prev.base === base ? prev.list : base) })), [base]);
  const resetBookings = useCallback(() => { setEdits(null); setHighlight(''); }, []);
  const branchId = catalog.branches.some(b => b.id === branch) ? branch : catalog.branches[0].id;

  return (
    <Ctx.Provider value={{ profile, tenant, catalog, customised, update, reset, resetBookings, bookings, setBookings, branchId, setBranchId, view, setView, highlight, setHighlight }}>
      {children}
    </Ctx.Provider>
  );
}

export function useDemo() {
  const d = useContext(Ctx);
  if (!d) throw new Error('useDemo needs DemoTenantProvider');
  return d;
}
