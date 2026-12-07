import { useEffect, useState } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { CLEAN_GAP, checkSlot, inr, simNow, therapistName, timeText, WA_ID, type Booking } from '../demo/schedule.ts';
import { Frame } from './Frame.tsx';

export function Scheduler({ compact = false, caption = '' }: { compact?: boolean; caption?: string }) {
  const { profile, tenant, catalog, bookings, setBookings, branchId, setBranchId, highlight, setHighlight, shifts } = useDemo();
  const bi = catalog.branches.findIndex(b => b.id === branchId);
  const branch = catalog.branches[bi];
  const therapists = profile.branches[bi].therapists;
  const menu = catalog.menus[branch.menu];
  const [serviceId, setServiceId] = useState('');
  const [dur, setDur] = useState(0);
  const [msg, setMsg] = useState('');
  const [picked, setPicked] = useState(''); // booking being moved
  const off = Array.from({ length: therapists }, (_, i) => i).filter(i => { const s = shifts[`${branch.id}:${i}`]; return s?.in === null || s?.out != null; });
  const service = menu.find(s => s.id === serviceId) ?? menu[0];
  const option = service.options.find(o => o.duration === dur) ?? service.options[0];

  const slots: number[] = [];
  for (let m = branch.openMin; m <= branch.closeMin - tenant.rules.slotStep; m += tenant.rules.slotStep) slots.push(m);
  const mine = bookings.filter(b => b.branch === branch.id);
  const span = branch.closeMin - branch.openMin;
  const pct = (m: number) => ((m - branch.openMin) / span) * 100;
  const hours = slots.filter(m => m % 60 === 0);

  const moving = mine.find(b => b.id === picked);
  const length = moving ? moving.end - moving.start : option.duration;
  const check = (start: number) => checkSlot(bookings, branch, therapists, start, length, moving?.id, off);

  const book = (start: number) => {
    const slot = check(start);
    if (!slot.ok) return;
    if (moving) {
      setBookings(list => list.map(b => (b.id === moving.id ? { ...b, start, end: start + length, room: slot.room, therapist: slot.therapist } : b)));
      setHighlight(moving.id); setPicked('');
      setMsg(`Moved ${moving.guest} to ${timeText(start)}, Room ${slot.room} with ${therapistName(slot.therapist)}. Nothing is saved.`);
      return;
    }
    const id = 'new-' + bookings.length;
    setBookings(list => [...list, { id, branch: branch.id, room: slot.room, therapist: slot.therapist, guest: 'Your test booking', serviceId: service.id, service: service.name, start, end: start + option.duration, price: option.price }]);
    setHighlight(id);
    setMsg(`Booked ${service.name} at ${timeText(start)} in Room ${slot.room} with ${therapistName(slot.therapist)}. Nothing is saved.`);
  };

  return (
    <Frame id="scheduler" title="Smart Scheduler" note="Pick a branch and treatment, then tap a free time. Rooms and therapists are checked together.">
      <div className="app" style={{ ['--brand' as string]: tenant.colors.brand['500'], ['--brand-dark' as string]: tenant.colors.brand['800'], ['--brand-soft' as string]: tenant.colors.brand['100'] }}>
        <div className="app-bar">
          <div><strong>{tenant.brand.name}</strong><span>{timeText(branch.openMin)} – {timeText(branch.closeMin)} · {branch.rooms} rooms · {therapists} therapists</span></div>
          <div className="tabs" role="group" aria-label={tenant.labels.selectLocationTitle}>
            {catalog.branches.map(b => <button type="button" key={b.id} aria-pressed={b.id === branch.id} onClick={() => { setBranchId(b.id); setMsg(''); setPicked(''); }}>{b.shortName}</button>)}
          </div>
        </div>
        <RoomsNow key={branch.id} branch={branch} list={mine} />
        {!compact && <>
        <div className="fields">
          <label>{tenant.labels.serviceSummary}
            <select value={service.id} onChange={e => { setServiceId(e.target.value); setDur(0); }}>
              {menu.map(s => <option key={s.id} value={s.id}>{s.name} · from {inr(s.options[0].price)}</option>)}
            </select>
          </label>
          <label>Duration
            <select value={option.duration} onChange={e => setDur(Number(e.target.value))}>
              {service.options.map(o => <option key={o.duration} value={o.duration}>{o.duration} min · {inr(o.price)}</option>)}
            </select>
          </label>
        </div>
        <div className="slots">
          {slots.map(m => {
            const s = check(m);
            return <button type="button" key={m} disabled={!s.ok} title={s.ok ? `Room ${s.room}, ${therapistName(s.therapist)}` : s.reason} onClick={() => book(m)}>{timeText(m)}</button>;
          })}
        </div>
        </>}
        <p className="status" role="status">{compact ? caption : moving ? `Moving ${moving.guest}: tap a new time, or tap the booking again to cancel.` : msg || `Tap a free time to book, or tap a booking below to move it. Rooms are held ${CLEAN_GAP} minutes for cleaning.`}</p>
        <div className="grid-scroll">
          <div className="room-grid">
            <div className="room-row head"><span /><div>{hours.map(h => <em key={h} style={{ left: pct(h) + '%' }}>{(Math.floor(h / 60) % 12) || 12}</em>)}</div></div>
            {Array.from({ length: branch.rooms }, (_, i) => i + 1).map(room => (
              <div className="room-row" key={room}>
                <span>Room {room}</span>
                <div>
                  {mine.filter(b => b.room === room).map(b => (
                    <span key={b.id}>
                      <s style={{ left: pct(b.end) + '%', width: (Math.min(CLEAN_GAP, branch.closeMin - b.end) / span) * 100 + '%' }} title="Cleaning gap" />
                      <i className={b.id === picked ? 'picked' : b.id === highlight ? 'hl' : b.id === WA_ID ? 'wa' : ''}
                        style={{ left: pct(b.start) + '%', width: ((b.end - b.start) / span) * 100 + '%' }}
                        title={`${b.guest} · ${b.service} · ${timeText(b.start)}–${timeText(b.end)} · ${therapistName(b.therapist)}`}
                        {...(!compact && { role: 'button', tabIndex: 0, 'aria-pressed': b.id === picked, onClick: () => setPicked(p => (p === b.id ? '' : b.id)), onKeyDown: (e: { key: string }) => { if (e.key === 'Enter') setPicked(b.id); } })}>
                        {b.guest}
                      </i>
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Frame>
  );
}

/* what each room is doing right now, counting down in real seconds from the sample day's clock */
function RoomsNow({ branch, list }: { branch: { openMin: number; closeMin: number; rooms: number }; list: Booking[] }) {
  const [sec, setSec] = useState(0);
  useEffect(() => { const t = setInterval(() => setSec(s => s + 1), 1000); return () => clearInterval(t); }, []);
  const now = simNow(branch) * 60 + sec;
  const left = (end: number) => { const s = Math.max(0, end * 60 - now); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  return (
    <ul className="rooms-now" aria-label={`Rooms at ${timeText(simNow(branch))}`}>
      {Array.from({ length: branch.rooms }, (_, i) => i + 1).map(room => {
        const busy = list.find(b => b.room === room && b.start * 60 <= now && b.end * 60 > now);
        const clean = !busy && list.find(b => b.room === room && b.end * 60 <= now && (b.end + CLEAN_GAP) * 60 > now);
        return (
          <li key={room} className={busy ? 'busy' : clean ? 'cleaning' : ''}>
            <b>Room {room}</b>
            <span>{busy ? `${therapistName(busy.therapist)} · ${left(busy.end)} left` : clean ? `Cleaning · ${left(clean.end + CLEAN_GAP)}` : 'Free'}</span>
          </li>
        );
      })}
    </ul>
  );
}
