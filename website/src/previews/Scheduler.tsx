import { useState } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { checkSlot, inr, therapistName, timeText, WA_ID } from '../demo/schedule.ts';
import { Frame } from './Frame.tsx';

export function Scheduler({ compact = false, caption = '' }: { compact?: boolean; caption?: string }) {
  const { profile, tenant, catalog, bookings, setBookings, branchId, setBranchId, highlight, setHighlight } = useDemo();
  const bi = catalog.branches.findIndex(b => b.id === branchId);
  const branch = catalog.branches[bi];
  const therapists = profile.branches[bi].therapists;
  const menu = catalog.menus[branch.menu];
  const [serviceId, setServiceId] = useState('');
  const [dur, setDur] = useState(0);
  const [msg, setMsg] = useState('');
  const service = menu.find(s => s.id === serviceId) ?? menu[0];
  const option = service.options.find(o => o.duration === dur) ?? service.options[0];

  const slots: number[] = [];
  for (let m = branch.openMin; m <= branch.closeMin - tenant.rules.slotStep; m += tenant.rules.slotStep) slots.push(m);
  const mine = bookings.filter(b => b.branch === branch.id);
  const span = branch.closeMin - branch.openMin;
  const pct = (m: number) => ((m - branch.openMin) / span) * 100;
  const hours = slots.filter(m => m % 60 === 0);

  const book = (start: number) => {
    const slot = checkSlot(bookings, branch, therapists, start, option.duration);
    if (!slot.ok) return;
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
            {catalog.branches.map(b => <button type="button" key={b.id} aria-pressed={b.id === branch.id} onClick={() => { setBranchId(b.id); setMsg(''); }}>{b.shortName}</button>)}
          </div>
        </div>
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
            const s = checkSlot(bookings, branch, therapists, m, option.duration);
            return <button type="button" key={m} disabled={!s.ok} title={s.ok ? `Room ${s.room}, ${therapistName(s.therapist)}` : s.reason} onClick={() => book(m)}>{timeText(m)}</button>;
          })}
        </div>
        </>}
        <p className="status" role="status">{compact ? caption : msg || 'Struck-through times have no free room or therapist, or run past closing.'}</p>
        <div className="grid-scroll">
          <div className="room-grid">
            <div className="room-row head"><span /><div>{hours.map(h => <em key={h} style={{ left: pct(h) + '%' }}>{(Math.floor(h / 60) % 12) || 12}</em>)}</div></div>
            {Array.from({ length: branch.rooms }, (_, i) => i + 1).map(room => (
              <div className="room-row" key={room}>
                <span>Room {room}</span>
                <div>
                  {mine.filter(b => b.room === room).map(b => (
                    <i key={b.id} className={b.id === highlight ? 'hl' : b.id === WA_ID ? 'wa' : ''}
                      style={{ left: pct(b.start) + '%', width: ((b.end - b.start) / span) * 100 + '%' }}
                      title={`${b.guest} · ${b.service} · ${timeText(b.start)}–${timeText(b.end)} · ${therapistName(b.therapist)}`}>
                      {b.guest}
                    </i>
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
