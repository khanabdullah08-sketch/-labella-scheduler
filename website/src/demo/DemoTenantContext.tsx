import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_PROFILE, VOCAB, buildCatalog, buildTenant, sanitizeProfile, verticalOf, type Catalog, type Profile, type Tenant, type Vertical } from './tenant.ts';
import { sampleDay, staffName, timeText, type Booking } from './schedule.ts';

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
  vertical: Vertical; vocab: (typeof VOCAB)[Vertical]; staff: (i: number) => string;
  /** who is using the console, and the edit and cancellation trail they leave */
  role: Role; setRole: (r: Role) => void;
  audit: AuditEntry[]; log: (text: string, at: number, who?: string) => void;
  punches: Punch[]; addPunch: (p: Punch) => void;
  /** vertical-specific demo counters: laser sessions done, consent signed, add-on total */
  ops: Record<string, number>; setOps: (patch: Record<string, number>) => void;
}
export type Role = 'owner' | 'gm' | 'desk';
export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', gm: 'Branch GM', desk: 'Front Desk' };
export interface AuditEntry { at: string; who: string; text: string }
export interface Punch { key: string; at: number; name: string; late: number }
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
  const [role, setRole] = useState<Role>('owner');
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [punches, setPunches] = useState<Punch[]>([]);
  const [ops, setOpsState] = useState<Record<string, number>>({ laser: 2, consent: 0, patch: 1, credits: 7 });
  const roleRef = useRef(role);
  roleRef.current = role;
  const log = useCallback((text: string, at: number, who?: string) => setAudit(a => [{ at: timeText(at), who: who ?? ROLE_LABEL[roleRef.current], text }, ...a].slice(0, 30)), []);
  const addPunch = useCallback((p: Punch) => setPunches(l => [p, ...l].slice(0, 12)), []);
  const setOps = useCallback((patch: Record<string, number>) => setOpsState(o => ({ ...o, ...patch })), []);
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
    setProfile(DEFAULT_PROFILE); setCustomised(false); setEdits(null); setShifts({}); setLaundry({}); setAudit([]); setPunches([]); setOpsState({ laser: 2, consent: 0, patch: 1, credits: 7 });
  }, []);

  const tenant = useMemo(() => buildTenant(profile), [profile]);
  const catalog = useMemo(() => buildCatalog(profile), [profile]);
  const base = useMemo(() => sampleDay(catalog, profile), [catalog, profile]);
  const bookings = edits && edits.base === base ? edits.list : base;
  const setBookings = useCallback((fn: (l: Booking[]) => Booking[]) =>
    setEdits(prev => ({ base, list: fn(prev && prev.base === base ? prev.list : base) })), [base]);
  const resetBookings = useCallback(() => { setEdits(null); setHighlight(''); setShifts({}); setLaundry({}); setAudit([]); setPunches([]); setOpsState({ laser: 2, consent: 0, patch: 1, credits: 7 }); }, []);
  const vertical = verticalOf(profile.category);
  const branchId = catalog.branches.some(b => b.id === branch) ? branch : catalog.branches[0].id;

  return (
    <Ctx.Provider value={{ profile, tenant, catalog, customised, update, reset, resetBookings, bookings, setBookings, branchId, setBranchId, view, setView, highlight, setHighlight, shifts, setShift, laundry, setWash, vertical, vocab: VOCAB[vertical], staff: i => staffName(i, vertical), role, setRole, audit, log, punches, addPunch, ops, setOps }}>
      {children}
    </Ctx.Provider>
  );
}

export function useDemo() {
  const d = useContext(Ctx);
  if (!d) throw new Error('useDemo needs DemoTenantProvider');
  return d;
}
