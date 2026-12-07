import { useState } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { inr } from '../demo/schedule.ts';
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
};
const PER_ROOM: Record<string, number> = { 'Massage oil (ml)': 600, 'Linen sets': 9, Towels: 20, 'Body scrub (g)': 400, 'Facial kits': 3, 'Hair product (ml)': 400, 'Nail care kits': 3 };

export function Inventory() {
  const { catalog, bookings, branchId } = useDemo();
  const [gst, setGst] = useState(5);
  const branch = catalog.branches.find(b => b.id === branchId)!;
  const menu = catalog.menus[branch.menu];
  const mine = bookings.filter(b => b.branch === branch.id);
  const used: Record<string, number> = {};
  for (const s of menu) for (const item of Object.keys(USE[s.cat])) used[item] ??= 0;
  for (const b of mine) for (const [item, q] of Object.entries(USE[menu.find(s => s.id === b.serviceId)!.cat])) used[item] += q;
  const gross = bookings.reduce((n, b) => n + b.price, 0);
  const taxable = gross / (1 + gst / 100);

  return (
    <Frame id="inventory" title="Inventory & Financial Intelligence" badge="Interactive preview · Roadmap" note={`Stock used by today’s treatments at ${branch.shortName}, and a revenue summary for all branches.`}>
      <div className="panels">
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
        <div className="panel">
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
        </div>
      </div>
    </Frame>
  );
}
