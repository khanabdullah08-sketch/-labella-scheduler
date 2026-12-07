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
  /** therapist check-ins and check-outs made in the demo, keyed "branchId:index"; null = not yet */
  shifts: Record<string, Shift>; setShift: (key: string, patch: Shift) => void;
  /** linen sets sent to wash and returned clean, per branch */
  laundry: Record<string, Wash>; setWash: (branch: string, wash: Wash) => void;
}
export interface Shift { in?: number | null; out?: number | null }
export interface Wash { washing: number; clean: number }
const Ctx = createContext<Demo | null>(null);
const KEY = 'cs-demo-profile';

export function DemoTenantProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState(DEFAULT_PROFILE);
  const [customised, setCustomised] = useState(false);
  const [branch, setBranchId] = useState('');
  const [view, setView] = useState<'simple' | 'pro'>('simple');
  const [highlight, setHighlight] = useState('');
  const [shifts, setShifts] = useState<Record<string, Shift>>({});
  const [laundry, setLaundry] = useState<Record<string, Wash>>({});
  const setShift = useCallback((key: string, patch: Shift) => setShifts(s => ({ ...s, [key]: { ...s[key], ...patch } })), []);
  const setWash = useCallback((branch: string, wash: Wash) => setLaundry(l => ({ ...l, [branch]: wash })), []);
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
    setProfile(DEFAULT_PROFILE); setCustomised(false); setEdits(null); setShifts({}); setLaundry({});
  }, []);

  const tenant = useMemo(() => buildTenant(profile), [profile]);
  const catalog = useMemo(() => buildCatalog(profile), [profile]);
  const base = useMemo(() => sampleDay(catalog, profile), [catalog, profile]);
  const bookings = edits && edits.base === base ? edits.list : base;
  const setBookings = useCallback((fn: (l: Booking[]) => Booking[]) =>
    setEdits(prev => ({ base, list: fn(prev && prev.base === base ? prev.list : base) })), [base]);
  const resetBookings = useCallback(() => { setEdits(null); setHighlight(''); setShifts({}); setLaundry({}); }, []);
  const branchId = catalog.branches.some(b => b.id === branch) ? branch : catalog.branches[0].id;

  return (
    <Ctx.Provider value={{ profile, tenant, catalog, customised, update, reset, resetBookings, bookings, setBookings, branchId, setBranchId, view, setView, highlight, setHighlight, shifts, setShift, laundry, setWash }}>
      {children}
    </Ctx.Provider>
  );
}

export function useDemo() {
  const d = useContext(Ctx);
  if (!d) throw new Error('useDemo needs DemoTenantProvider');
  return d;
}
