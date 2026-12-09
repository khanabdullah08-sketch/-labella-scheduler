import { useState } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { inr, simNow, timeText } from '../demo/schedule.ts';
import { Frame } from './Frame.tsx';

/* sample consumption per treatment, by menu category */
const USE: Record<string, Record<string, number>> = {
  Massage: { 'Massage oil (ml)': 40, 'Linen sets': 1, Towels: 2 },
  Ayurveda: { 'Massage oil (ml)': 120, 'Linen sets': 1, Towels: 3 },
  Body: { 'Body scrub (g)': 150, 'Linen sets': 1, Towels: 3 },
  Face: { 'Facial kits': 1, Towels: 2 },
  Hair: { 'Hair product (ml)': 60, Towels: 2 },
  Nails: { 'Nail care kits': 1, Towels: 1 },
  Therapy: { 'Massage oil (ml)': 20, Towels: 1 },
  Bridal: { 'Make-up kits': 1, Towels: 3 },
  Laser: { 'Cooling gel (ml)': 15, 'Disposable tips': 1 },
  Peel: { 'Peel solution (ml)': 8, 'Neutraliser (ml)': 8 },
  Procedure: { 'PRP kits': 1, 'Disposable needles': 2 },
};
const PER_ROOM: Record<string, number> = { 'Massage oil (ml)': 600, 'Linen sets': 9, Towels: 20, 'Body scrub (g)': 400, 'Facial kits': 3, 'Hair product (ml)': 400, 'Nail care kits': 3, 'Make-up kits': 4, 'Cooling gel (ml)': 400, 'Disposable tips': 40, 'Peel solution (ml)': 300, 'Neutraliser (ml)': 300, 'PRP kits': 10, 'Disposable needles': 30 };

export function Inventory({ compact = false }: { compact?: boolean }) {
  const { catalog, bookings, setBookings, branchId, laundry, setWash, staff, vertical } = useDemo();
  const [gst, setGst] = useState(5);
  const branch = catalog.branches.find(b => b.id === branchId)!;
  const menu = catalog.menus[branch.menu];
  const now = simNow(branch);
  // stock moves and linen becomes soiled only once a session has finished
  const mine = bookings.filter(b => b.branch === branch.id && b.end <= now);
  const running = bookings.filter(b => b.branch === branch.id && b.start <= now && b.end > now);
  const wash = laundry[branch.id] ?? { washing: 0, clean: 0 };
  const finished = mine.length; // one linen set per finished session
  const soiled = Math.max(0, finished - wash.washing - wash.clean);
  const used: Record<string, number> = {};
  for (const s of menu) for (const item of Object.keys(USE[s.cat])) used[item] ??= 0;
  for (const b of mine) for (const [item, q] of Object.entries(USE[menu.find(s => s.id === b.serviceId)!.cat])) used[item] += q;
  const gross = bookings.reduce((n, b) => n + b.price, 0);
  const taxable = gross / (1 + gst / 100);

  return (
    <Frame id="inventory" title="Inventory & Financial Intelligence" badge="Interactive preview · Roadmap" note={`Stock and linen used by finished sessions at ${branch.shortName}${compact ? '.' : ', and a revenue summary for all branches.'}`}>
      <div className="panels">
        <div className="panel wide">
          <h4>Linen &amp; laundry</h4>
          <div className="stats">
            <div><span>Soiled, awaiting wash</span><b>{soiled}</b></div>
            <div><span>In the wash</span><b>{wash.washing}</b></div>
            <div><span>Washed and ready</span><b>{wash.clean}</b></div>
          </div>
          {!compact && <div className="row start">
            <button type="button" className="btn" disabled={!soiled} onClick={() => setWash(branch.id, { ...wash, washing: wash.washing + soiled })}>Send {soiled} to wash</button>
            <button type="button" className="btn" disabled={!wash.washing} onClick={() => setWash(branch.id, { washing: 0, clean: wash.clean + wash.washing })}>Mark batch clean</button>
            {running[0] && <button type="button" className="btn" onClick={() => setBookings(list => list.map(b => (b.id === running[0].id ? { ...b, end: now } : b)))}>End {staff(running[0].therapist)}’s session (due {timeText(running[0].end)})</button>}
          </div>}
        </div>
        {vertical === 'clinic' && !compact && <div className="panel wide">
          <h4>Batch &amp; expiry <span className="chip">Roadmap preview</span></h4>
          <div className="table-scroll"><table>
            <thead><tr><th>Item</th><th>Batch</th><th>Expires</th><th>Status</th></tr></thead>
            <tbody>
              <tr><td>Cooling gel</td><td>Sample batch A</td><td>Mar 2027</td><td>In date</td></tr>
              <tr><td>PRP kits</td><td>Sample batch B</td><td>Jan 2027</td><td className="low">Use first</td></tr>
              <tr><td>Peel solution</td><td>Sample batch C</td><td>Aug 2027</td><td>In date</td></tr>
            </tbody>
          </table></div>
          <p className="muted-note">Sample batches. GST billing for each procedure is in the summary below.</p>
        </div>}
        <div className="panel">
          <h4>Automatic consumable deduction</h4>
          <div className="table-scroll"><table>
            <thead><tr><th>Item</th><th>Opening</th><th>Used</th><th>Left</th></tr></thead>
            <tbody>{Object.entries(used).map(([item, q]) => {
              const start = PER_ROOM[item] * branch.rooms, left = start - q;
              return <tr key={item}><td>{item}</td><td>{start}</td><td>−{q}</td><td className={left < start * 0.35 ? 'low' : ''}>{left}{left < start * 0.35 ? ' · reorder' : ''}</td></tr>;
            })}</tbody>
          </table></div>
        </div>
        {!compact && <div className="panel">
          <h4>GST-ready revenue summary</h4>
          <label className="inline">GST rate
            <select value={gst} onChange={e => setGst(Number(e.target.value))}><option value={5}>5%</option><option value={18}>18%</option></select>
          </label>
          <dl>
            <dt>Gross revenue (tax inclusive)</dt><dd>{inr(gross)}</dd>
            <dt>Taxable value</dt><dd>{inr(taxable)}</dd>
            <dt>CGST ({gst / 2}%)</dt><dd>{inr((gross - taxable) / 2)}</dd>
            <dt>SGST ({gst / 2}%)</dt><dd>{inr((gross - taxable) / 2)}</dd>
          </dl>
          <p className="muted-note">Illustration only. Confirm your rate and treatment with your accountant.</p>
        </div>}
      </div>
    </Frame>
  );
}
