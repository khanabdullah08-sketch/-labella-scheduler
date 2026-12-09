import { useDemo } from '../demo/DemoTenantContext.tsx';
import { LATE_AFTER, shiftStart, simNow, timeText, usualArrival } from '../demo/schedule.ts';
import { BIOMETRIC_BADGE } from '../tour/script.ts';
import { punchIn } from '../demo/actions.ts';
import { Frame } from './Frame.tsx';

const hm = (m: number) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`;

/** Biometric attendance: a fingerprint punch marks staff present and opens their slots on the scheduler grid. */
export function Team({ compact = false }: { compact?: boolean }) {
  const demo = useDemo();
  const { profile, catalog, bookings, branchId, setBranchId, shifts, setShift, staff, vocab, punches, log } = demo;
  const bi = catalog.branches.findIndex(b => b.id === branchId);
  const br = catalog.branches[bi];
  const count = profile.branches[bi].therapists;
  const now = simNow(br);
  const team = Array.from({ length: count }, (_, i) => {
    const key = `${br.id}:${i}`;
    const s = shifts[key];
    const start = shiftStart(i, count, br.openMin);
    const inAt = s?.in === undefined ? usualArrival(i, count, br.openMin) : s.in;
    const outAt = s?.out ?? null;
    const mine = bookings.filter(b => b.branch === br.id && b.therapist === i);
    return {
      key, i, name: staff(i), start, inAt, outAt, busy: mine.find(b => b.start <= now && b.end > now),
      late: inAt === null ? 0 : Math.max(0, inAt - start - LATE_AFTER) && inAt - start,
      worked: inAt === null ? 0 : Math.max(0, (outAt ?? now) - inAt),
    };
  });
  const present = team.filter(t => t.inAt !== null && t.outAt === null);

  const punch = (t: (typeof team)[number]) => punchIn(demo, bi, t.i);
  // today's earlier punches come from the usual arrival times; live ones from the buttons
  const feed = [
    ...punches.filter(p => p.key.startsWith(br.id + ':')).map(p => ({ at: p.at, name: p.name, late: p.late, live: true })),
    ...team.filter(t => t.inAt !== null && !punches.some(p => p.key === t.key)).map(t => ({ at: t.inAt!, name: t.name, late: t.inAt! - t.start > LATE_AFTER ? t.inAt! - t.start : 0, live: false })),
  ].sort((a, b) => b.at - a.at || Number(b.live) - Number(a.live)).slice(0, 5);

  return (
    <Frame id="team" title="Biometric Attendance & Shifts" badge={BIOMETRIC_BADGE}
      note={`${br.shortName} at ${timeText(now)}: ${present.length} of ${team.length} ${vocab.staffs} on shift, ${present.filter(t => !t.busy).length} free on the floor.`}
      actions={<div className="tabs" role="group" aria-label="Branch">{catalog.branches.map(b => <button type="button" key={b.id} aria-pressed={b.id === br.id} onClick={() => setBranchId(b.id)}>{b.shortName}</button>)}</div>}>
      <div className="punches" aria-live="polite">
        <h4>ZKTeco K40 Pro+ punch feed</h4>
        <ul>{feed.map((p, i) => (
          <li key={i} className={p.live ? 'live' : ''}>
            <time>{timeText(p.at)}</time> Fingerprint Verified · <b>{p.name}</b>
            {p.late ? <span className="flag">Late +{p.late} min</span> : <span className="ok">On time</span>}
            {p.live && <em> · slots unlocked</em>}
          </li>
        ))}</ul>
      </div>
      <div className="table-scroll"><table className="team">
        <thead><tr><th>{vocab.staff[0].toUpperCase() + vocab.staff.slice(1)}</th><th>Shift</th><th>In</th><th>Hours</th><th>Status</th>{!compact && <th><span className="skip">Action</span></th>}</tr></thead>
        <tbody>{team.map(t => (
          <tr key={t.key}>
            <td>{t.name}</td>
            <td>{timeText(t.start)}</td>
            <td>{t.inAt === null ? '—' : timeText(t.inAt)}{t.late ? <span className="flag">Late</span> : null}</td>
            <td>{t.inAt === null ? '—' : hm(t.worked)}</td>
            <td>{t.inAt === null ? 'Not arrived · slots locked' : t.outAt !== null ? 'Shift ended' : t.busy ? 'In session' : 'Present · free'}</td>
            {!compact && <td>
              {t.inAt === null || t.outAt !== null
                ? <button type="button" className="link" onClick={() => punch(t)}>Simulate punch</button>
                : <button type="button" className="link" disabled={!!t.busy} onClick={() => { setShift(t.key, { out: now }); log(`${t.name} punched out at ${timeText(now)}`, now, 'ZKTeco K40 Pro+'); }}>Punch out</button>}
            </td>}
          </tr>
        ))}</tbody>
      </table></div>
      <p className="muted-note">Sample punches. Connecting a real device is arranged with you during set-up.</p>
    </Frame>
  );
}
