import { useState } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { addOn, bookFirst } from '../demo/actions.ts';
import { inr, simNow, timeText } from '../demo/schedule.ts';
import { Frame } from './Frame.tsx';

export const ADDONS: [string, number][] = [['Head massage', 400], ['Bond repair treatment', 1200], ['Blow-dry finish', 600]];
const COURSE = 6, INTERVAL = 28;
const dateIn = (days: number) => new Date(Date.UTC(2026, 11, 9 + days)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Salon: appointments and walk-ins in one queue, with an add-on upsell on a seated guest. */
export function ChairQueue({ compact = false }: { compact?: boolean }) {
  const d = useDemo();
  const { catalog, bookings, branchId, staff, vocab, highlight } = d;
  const bi = catalog.branches.findIndex(b => b.id === branchId), br = catalog.branches[bi], now = simNow(br);
  const queue = bookings.filter(b => b.branch === br.id && ((b.end > now && b.start < now + 120) || b.id.startsWith('walkin'))).sort((a, b) => Number(b.id.startsWith('walkin')) - Number(a.id.startsWith('walkin')) || a.start - b.start).slice(0, 8);
  const [pick, setPick] = useState(0);
  return (
    <Frame id="queue" title="Chair queue & add-ons" badge="Queue & add-ons preview" note={`${br.shortName}: walk-ins and appointments share one queue.`}>
      <ul className="queue">
        {queue.map(b => (
          <li key={b.id} className={b.id === highlight ? 'hl' : ''}>
            <span className="tag">{b.id.startsWith('walkin') ? 'Walk-in' : 'Appointment'}</span>
            <b>{b.guest || 'Guest'}</b> · {b.service} · {vocab.unit} {b.room} · {staff(b.therapist)} · {timeText(b.start)} · <strong>{inr(b.price)}</strong>
            {!compact && <button type="button" className="link" onClick={() => addOn(d, b.id, ADDONS[pick][0], ADDONS[pick][1])}>+ {ADDONS[pick][0]}</button>}
          </li>
        ))}
      </ul>
      {!compact && <div className="row start">
        <button type="button" className="btn" onClick={() => bookFirst(d, bi, 'haircut', 'Walk-in guest', 'walkin-' + bookings.length, now)}>Add a walk-in</button>
        <label className="inline">Add-on<select value={pick} onChange={e => setPick(Number(e.target.value))}>{ADDONS.map(([n, c], i) => <option key={n} value={i}>{n} · {inr(c)}</option>)}</select></label>
      </div>}
    </Frame>
  );
}

/** Clinic: six-visit course tracker, one laser shared by every room, and digital consent. */
export function Packages({ compact = false }: { compact?: boolean }) {
  const d = useDemo();
  const { catalog, bookings, branchId, ops, setOps, staff, log } = d;
  const bi = catalog.branches.findIndex(b => b.id === branchId), br = catalog.branches[bi], now = simNow(br);
  const laser = bookings.find(b => b.branch === br.id && b.serviceId === 'laser' && b.start <= now && b.end > now);
  const done = ops.laser, signed = ops.consent === 1;
  const next = bookings.filter(b => b.branch === br.id && b.serviceId === 'laser' && b.start >= now).sort((a, b) => a.start - b.start)[0];
  return (
    <Frame id="packages" title="Courses, laser & consent" badge="Packages & consent preview" note={`${br.shortName}: course progress, the laser machine and consent in one place.`}>
      <div className="panels">
        <div className="panel">
          <h4>Aarav · Laser Hair Reduction</h4>
          <p className="big" aria-live="polite">Session {Math.min(done + (ops.justDone ? 0 : 1), COURSE)} of {COURSE} · {ops.justDone ? `Next due in ${INTERVAL} days (${dateIn(INTERVAL)})` : 'Due today'}</p>
          <div className="dots" aria-hidden="true">{Array.from({ length: COURSE }, (_, i) => <i key={i} className={i < done ? 'on' : ''} />)}</div>
          <p className="muted-note">{done} of {COURSE} completed. Visit log: before and after photos attached to each visit (sample).</p>
          {!compact && <button type="button" className="btn" disabled={!signed || !!ops.justDone || done >= COURSE} onClick={() => { setOps({ laser: done + 1, justDone: 1 }); log(`Completed laser session ${done + 1} of ${COURSE} for Aarav`, now); }}>Complete today’s session</button>}
        </div>
        <div className="panel">
          <h4>Consent</h4>
          <p><span className={'pill ' + (signed ? 'ok' : 'warn')}>{signed ? '✔ Digital consent signed' : 'Consent pending'}</span></p>
          {!compact && !signed && <button type="button" className="btn" onClick={() => { setOps({ consent: 1 }); log('Digital procedure consent signed by Aarav', now); }}>Capture consent</button>}
          <h4>Laser machine</h4>
          <p><span className={'pill ' + (laser ? 'warn' : 'ok')}>{laser ? `🔒 In use · ${staff(laser.therapist)} until ${timeText(laser.end)}` : 'Free'}</span></p>
          <p className="muted-note">One laser, one doctor: the machine and the doctor are booked together, in any suite.</p>
          {!compact && <button type="button" className="btn" onClick={() => bookFirst(d, bi, 'laser', 'Aarav (laser)', 'laser-' + bookings.length, now)}>Book next laser slot{next ? ` (after ${timeText(next.end)})` : ''}</button>}
        </div>
      </div>
    </Frame>
  );
}
