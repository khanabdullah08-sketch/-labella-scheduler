import { useDemo } from '../demo/DemoTenantContext.tsx';
import { inr, metrics, timeText } from '../demo/schedule.ts';
import { ROLE_LABEL, type Role } from '../demo/DemoTenantContext.tsx';
import { AuditLog } from './AuditLog.tsx';
import { Frame } from './Frame.tsx';

const Bar = ({ label, value, max, text }: { label: string; value: number; max: number; text: string }) => (
  <div className="bar"><span>{label}</span><div><i style={{ width: `${max ? Math.min(100, (value / max) * 100) : 0}%` }} /></div><b>{text}</b></div>
);

/* sample pay rule, to show the shape of the roadmap payroll: day rate plus commission on sessions */
const DAY_RATE = 700, COMMISSION = 0.1;
const download = (name: string, rows: (string | number)[][]) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n')], { type: 'text/csv' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

function Payroll() {
  const { profile, tenant, catalog, bookings, branchId, staff, vocab, vertical } = useDemo();
  const bi = catalog.branches.findIndex(b => b.id === branchId);
  const br = catalog.branches[bi];
  const pay = Array.from({ length: profile.branches[bi].therapists }, (_, i) => {
    const done = bookings.filter(b => b.branch === br.id && b.therapist === i);
    const sales = done.reduce((n, b) => n + b.price, 0);
    const retail = vertical === 'salon' ? done.length * 350 : 0;
    return { name: staff(i), sessions: done.length, sales, retail, pay: DAY_RATE + sales * COMMISSION + retail * 0.05 };
  });
  const accounts = () => download(`${tenant.slug}-sample-sales.csv`, [['Branch', 'Treatment', 'Gross', 'Taxable', 'CGST 2.5%', 'SGST 2.5%'],
    ...bookings.map(b => { const t = b.price / 1.05; return [b.branch, b.service, b.price, t.toFixed(2), ((b.price - t) / 2).toFixed(2), ((b.price - t) / 2).toFixed(2)]; })]);
  return (
    <div className="panel wide" id="payroll">
      <h4>{vocab.staff[0].toUpperCase() + vocab.staff.slice(1)} payroll · {br.shortName} · today <span className="chip">Roadmap preview</span></h4>
      <p className="muted-note">Sample rule: {inr(DAY_RATE)} a day plus {COMMISSION * 100}% of service value{vertical === 'salon' ? ' and 5% of retail sales' : ''}.</p>
      <div className="table-scroll"><table>
        <thead><tr><th>{vocab.staff[0].toUpperCase() + vocab.staff.slice(1)}</th><th>Sessions</th><th>Session value</th>{vertical === 'salon' && <th>Retail (sample)</th>}<th>Payable</th></tr></thead>
        <tbody>{pay.map(p => <tr key={p.name}><td>{p.name}</td><td>{p.sessions}</td><td>{inr(p.sales)}</td>{vertical === 'salon' && <td>{inr(p.retail)}</td>}<td>{inr(p.pay)}</td></tr>)}</tbody>
      </table></div>
      <button type="button" className="btn" onClick={accounts}>Download sample GST file for your CA (CSV)</button>
    </div>
  );
}

export function Dashboard({ compact = false }: { compact?: boolean }) {
  const { profile, catalog, bookings, view, setView, branchId, role, setRole, staff, vocab } = useDemo();
  const rows = catalog.branches.map(b => ({ b, ...metrics(bookings, b) }));
  const total = rows.reduce((t, r) => ({ count: t.count + r.count, revenue: t.revenue + r.revenue, minutes: t.minutes + r.minutes, capacity: t.capacity + r.capacity }), { count: 0, revenue: 0, minutes: 0, capacity: 0 });
  const rooms = catalog.branches.reduce((n, b) => n + b.rooms, 0);

  const open = Math.min(...catalog.branches.map(b => b.openMin));
  const close = Math.max(...catalog.branches.map(b => b.closeMin));
  const peak = [];
  for (let h = Math.floor(open / 60) * 60; h < close; h += 60) {
    const busy = bookings.reduce((n, x) => n + Math.max(0, Math.min(x.end, h + 60) - Math.max(x.start, h)), 0);
    peak.push({ h, pct: Math.round((busy / (rooms * 60)) * 100) });
  }
  const top = Math.max(1, ...peak.map(p => p.pct));

  const bi = catalog.branches.findIndex(b => b.id === branchId), bi0 = bi;
  const br = catalog.branches[bi];
  const team = Array.from({ length: profile.branches[bi].therapists }, (_, i) => {
    const mins = bookings.filter(x => x.branch === br.id && x.therapist === i).reduce((n, x) => n + x.end - x.start, 0);
    return { name: staff(i), mins, pct: Math.round((mins / (br.closeMin - br.openMin)) * 100) };
  }).sort((a, b) => b.mins - a.mins).slice(0, 8);

  return (
    <Frame id="dashboard" title="Owner Dashboard" note="Today across every centre, from the sample bookings on the schedule."
      actions={
        <div className="row start">
          <div className="tabs" role="group" aria-label="Access level">
            {(Object.keys(ROLE_LABEL) as Role[]).map(r => <button type="button" key={r} aria-pressed={role === r} onClick={() => setRole(r)}>{ROLE_LABEL[r]}</button>)}
          </div>
          {role !== 'desk' && <div className="tabs" role="group" aria-label="Dashboard view">
            {(['simple', 'pro'] as const).map(v => <button type="button" key={v} aria-pressed={view === v} onClick={() => setView(v)}>{v === 'simple' ? 'Simple View' : 'Pro View'}</button>)}
          </div>}
        </div>
      }>
      <p className="muted-note role-note" role="status">{role === 'owner' ? 'Owner: every centre, revenue, payroll and the audit trail.' : role === 'gm' ? 'Branch GM: this centre’s revenue and the audit trail. Chain comparison and payroll stay with the Owner.' : 'Front Desk: bookings and utilisation only. Revenue, analytics and the audit trail are hidden.'} <span className="chip">Role split: preview</span></p>
      <div className="stats">
        <div><span>Bookings today</span><b>{total.count}</b></div>
        <div><span>Room utilisation</span><b>{Math.round((total.minutes / total.capacity) * 100)}%</b></div>
        <div><span>Today’s revenue{role === 'gm' ? ` · ${catalog.branches[bi0].shortName}` : ''}</span><b>{role === 'desk' ? 'Hidden' : inr(role === 'gm' ? rows[bi0].revenue : total.revenue)}</b></div>
      </div>
      {role !== 'desk' && <div className="panels"><AuditLog /></div>}
      {view === 'pro' && role !== 'desk' && (
        <div className="panels">
          {role === 'owner' && <div className="panel wide">
            <h4>Branch comparison</h4>
            <div className="table-scroll"><table>
              <thead><tr><th>Branch</th><th>Bookings</th><th>Utilisation</th><th>Revenue</th><th>Avg. ticket</th></tr></thead>
              <tbody>{rows.map(r => <tr key={r.b.id}><td>{r.b.shortName}</td><td>{r.count}</td><td>{r.utilisation}%</td><td>{inr(r.revenue)}</td><td>{inr(r.count ? r.revenue / r.count : 0)}</td></tr>)}</tbody>
            </table></div>
          </div>}
          {!compact && <>
          <div className="panel">
            <h4>Peak-hour occupancy (all rooms)</h4>
            {peak.map(p => <Bar key={p.h} label={timeText(p.h).replace(':00', '')} value={p.pct} max={top} text={p.pct + '%'} />)}
          </div>
          <div className="panel">
            <h4>{vocab.staff[0].toUpperCase() + vocab.staff.slice(1)} efficiency · {br.shortName}</h4>
            {team.map(s => <Bar key={s.name} label={s.name} value={s.pct} max={100} text={s.pct + '%'} />)}
          </div>
          <div className="panel wide">
            <h4 id="retention">Retention alerts (illustrative)</h4>
            <ul className="alerts">
              <li><b>Regular guest overdue.</b> A monthly {catalog.menus.standard[0].name} guest is 45 days overdue for the usual visit. Suggested: send a WhatsApp reminder.</li>
              <li><b>Package expiring.</b> 3 sessions unused, expiring in 9 days. Suggested: offer two open weekday slots.</li>
              <li><b>Quiet window.</b> {rows.reduce((a, r) => (r.utilisation < a.utilisation ? r : a)).b.shortName} has the most spare capacity today. Suggested: a same-day offer.</li>
            </ul>
          </div>
          {role === 'owner' && <Payroll />}
          </>}
        </div>
      )}
    </Frame>
  );
}
