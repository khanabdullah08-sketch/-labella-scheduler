import { useEffect, useState } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { bookFirst } from '../demo/actions.ts';
import { findSlot, inr, offList, simNow, timeText } from '../demo/schedule.ts';
import { Frame } from './Frame.tsx';

export const HOLD_SECONDS = 7 * 60;
export const HOLD_ID = 'hold-guest';

/** The guest's side: the client's own booking link. Choosing a time holds the room and practitioner for seven minutes. */
export function GuestBooking({ step, frozen = false }: { step?: number; frozen?: boolean }) {
  const d = useDemo();
  const { tenant, catalog, bookings, setBookings, branchId, setBranchId, profile, vocab, staff, shifts, log } = d;
  const [local, setLocal] = useState(1);
  const [svc, setSvc] = useState(0);
  const [left, setLeft] = useState(HOLD_SECONDS);
  const [note, setNote] = useState('');
  const s = step ?? local;
  const bi = Math.max(0, catalog.branches.findIndex(b => b.id === branchId)), br = catalog.branches[bi];
  const menu = catalog.menus[br.menu], sv = menu[svc] ?? menu[0], opt = sv.options[0];
  const count = profile.branches[bi].therapists, off = offList(shifts, br.id, count);
  const held = bookings.find(b => b.id === HOLD_ID);
  const now = simNow(br);

  useEffect(() => { if (held) setLeft(HOLD_SECONDS); }, [!!held]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!held || frozen) return;
    const t = setInterval(() => setLeft(l => l - 1), 1000);
    return () => clearInterval(t);
  }, [!!held, frozen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (held && left <= 0) { setBookings(list => list.filter(b => b.id !== HOLD_ID)); setNote('The hold ran out and the time went back on the grid.'); }
  }, [left]); // eslint-disable-line react-hooks/exhaustive-deps

  const times: number[] = [];
  for (let t = Math.ceil(now / 30) * 30; t + opt.duration <= br.closeMin && times.length < 6; t += 30) {
    if (findSlot(bookings, br, count, t, opt.duration, sv.id, undefined, off).ok) times.push(t);
  }
  const hold = (t: number) => {
    setBookings(list => list.filter(b => b.id !== HOLD_ID));
    if (bookFirst(d, bi, sv.id, 'Guest (held)', HOLD_ID, t, 'Booking link')) { setNote(''); setLocal(3); }
  };
  const confirm = () => {
    if (!held) return;
    setBookings(list => list.map(b => (b.id === HOLD_ID ? { ...b, id: 'new-' + list.length, guest: 'Your test booking' } : b)));
    log(`Online booking confirmed: ${held.service} at ${timeText(held.start)}`, now, 'Booking link');
    setNote(`Booked ${held.service} at ${timeText(held.start)}. Nothing is saved.`); setLocal(1);
  };
  const release = () => { setBookings(list => list.filter(b => b.id !== HOLD_ID)); setNote('Hold released.'); setLocal(2); };
  const clock = `${Math.floor(Math.max(0, left) / 60)}:${String(Math.max(0, left) % 60).padStart(2, '0')}`;

  return (
    <Frame id="booking" title="Guest self-booking" badge="Live booking link" note="What your guest sees on your own branded link.">
      <div className="guest" style={{ ['--brand' as string]: tenant.colors.brand['500'] }}>
        <p className="url" aria-label="Booking link">🔒 book.<b>{tenant.slug}</b>.in</p>
        <h4>{tenant.brand.name}</h4>
        <p className="muted-note">1 · Choose a {vocab.centre}</p>
        <div className="choices" role="group" aria-label={`Choose a ${vocab.centre}`}>
          {catalog.branches.filter(b => step === undefined || b.id === br.id).map(b => <button type="button" key={b.id} aria-pressed={b.id === br.id} disabled={step !== undefined} onClick={() => { setBranchId(b.id); setLocal(2); setNote(''); }}>{b.shortName}</button>)}
        </div>
        {s >= 2 && <>
          <p className="muted-note">2 · Choose a treatment</p>
          <div className="choices" role="group" aria-label="Choose a treatment">
            {menu.map((m, i) => step !== undefined && i !== svc ? null : <button type="button" key={m.id} aria-pressed={i === svc} disabled={step !== undefined} onClick={() => { setSvc(i); setLocal(2); }}>{m.name} · {inr(m.options[0].price)}</button>)}
          </div>
        </>}
        {s >= 2 && <>
          <p className="muted-note">3 · Choose a time</p>
          <div className="slots">{times.map(t => <button type="button" key={t} disabled={step !== undefined || !!held} onClick={() => hold(t)}>{timeText(t)}</button>)}</div>
        </>}
        {held && <div className="hold" role="status">
          <b className={left < 60 ? 'low' : ''}>⏱ {clock}</b>
          <span>{timeText(held.start)} is held for you: {vocab.unit} {held.room} and {staff(held.therapist)} are reserved. Anyone else now sees this time as taken.</span>
          {step === undefined && <><button type="button" className="btn primary" onClick={confirm}>Confirm booking</button><button type="button" className="link" onClick={release}>Release</button></>}
        </div>}
        {!held && note && <p className="status" role="status">{note}</p>}
      </div>
    </Frame>
  );
}
