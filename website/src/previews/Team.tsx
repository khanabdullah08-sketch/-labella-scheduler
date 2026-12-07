import { useDemo } from '../demo/DemoTenantContext.tsx';
import { simNow, therapistName, timeText } from '../demo/schedule.ts';
import { Frame } from './Frame.tsx';

export function Team({ compact = false }: { compact?: boolean }) {
  const { profile, catalog, bookings, branchId, setBranchId, shifts, setShift } = useDemo();
  const bi = catalog.branches.findIndex(b => b.id === branchId);
  const br = catalog.branches[bi];
  const now = simNow(br);
  const team = Array.from({ length: profile.branches[bi].therapists }, (_, i) => {
    const key = `${br.id}:${i}`;
    const s = shifts[key];
    // sample log: everyone arrived around opening time unless changed here
    const inAt = s?.in === undefined ? br.openMin - 10 + (i % 4) * 5 : s.in;
    const outAt = s?.out ?? null;
    const mine = bookings.filter(b => b.branch === br.id && b.therapist === i);
    const busy = mine.find(b => b.start <= now && b.end > now);
    return {
      key, name: therapistName(i), inAt, outAt, busy,
      pct: Math.round((mine.reduce((n, b) => n + b.end - b.start, 0) / (br.closeMin - br.openMin)) * 100),
    };
  });
  const onFloor = team.filter(t => t.inAt !== null && t.outAt === null);

  return (
    <Frame id="team" title="Therapist Attendance & Shifts" badge="Live roster · self check-in preview"
      note={`${br.shortName} at ${timeText(now)}: ${onFloor.length} of ${team.length} on shift, ${onFloor.filter(t => !t.busy).length} free on the floor.`}
      actions={<div className="tabs" role="group" aria-label="Branch">{catalog.branches.map(b => <button type="button" key={b.id} aria-pressed={b.id === br.id} onClick={() => setBranchId(b.id)}>{b.shortName}</button>)}</div>}>
      <div className="table-scroll"><table className="team">
        <thead><tr><th>Therapist</th><th>In</th><th>Out</th><th>Now</th><th>Booked</th>{!compact && <th><span className="skip">Action</span></th>}</tr></thead>
        <tbody>{team.map(t => (
          <tr key={t.key}>
            <td>{t.name}</td>
            <td>{t.inAt === null ? '—' : timeText(t.inAt)}</td>
            <td>{t.outAt === null ? '—' : timeText(t.outAt)}</td>
            <td>{t.inAt === null ? 'Not arrived' : t.outAt !== null ? 'Shift ended' : t.busy ? 'In session' : 'Free'}</td>
            <td>{t.pct}%</td>
            {!compact && <td>
              <button type="button" className="link" disabled={!!t.busy}
                onClick={() => setShift(t.key, t.inAt === null || t.outAt !== null ? { in: now, out: null } : { out: now })}>
                {t.inAt === null || t.outAt !== null ? 'Check in' : 'Check out'}
              </button>
            </td>}
          </tr>
        ))}</tbody>
      </table></div>
    </Frame>
  );
}
