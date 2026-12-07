import { useEffect, useState } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { CATEGORY_LABEL, MAX_BRANCHES, type Category, type ProfileBranch } from '../demo/tenant.ts';
import { timeText } from '../demo/schedule.ts';
import { exportConfig } from './export.ts';

/* keeps typing free and applies the (sanitised) value when the field is left */
function Field({ value, onCommit, ...rest }: { value: string | number; onCommit: (v: string) => void; type?: string; min?: number; max?: number; 'aria-label'?: string }) {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  return <input {...rest} value={v} onChange={e => setV(e.target.value)}
    onBlur={() => v !== String(value) && onCommit(v)} onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} />;
}
const HOURS = Array.from({ length: 48 }, (_, i) => 360 + i * 30).filter(m => m <= 1470);

export function Customise() {
  const { profile, catalog, update, reset, customised } = useDemo();
  const setBranch = (i: number, patch: Partial<ProfileBranch>) =>
    update({ branches: profile.branches.map((b, j) => (j === i ? { ...b, ...patch } : b)) });
  const [founder, setFounder] = useState(false);
  useEffect(() => { setFounder(new URLSearchParams(location.search).has('founder') || sessionStorage.getItem('cs-founder') === '1'); }, []);
  useEffect(() => { if (founder) sessionStorage.setItem('cs-founder', '1'); }, [founder]);

  return (
    <details className="customise" id="customise">
      <summary>
        <span className="swatch" style={{ background: profile.color }} />
        <strong>{profile.name}</strong>
        <span>{profile.branches.length} {profile.branches.length === 1 ? 'branch' : 'branches'} · {customised ? 'your setup' : 'sample business'}</span>
        <em>Edit details</em>
      </summary>
      <div className="fields">
        <label>Business name<Field value={profile.name} onCommit={name => update({ name })} /></label>
        <label>Type
          <select value={profile.category} onChange={e => update({ category: e.target.value as Category, prices: {} })}>
            {Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label>Brand colour<input type="color" value={profile.color} onChange={e => update({ color: e.target.value })} /></label>
      </div>

      <h4>Branches</h4>
      <div className="table-scroll">
        <table>
          <thead><tr><th>Name</th><th>City</th><th>Rooms</th><th>Therapists</th><th>Opens</th><th>Closes</th><th /></tr></thead>
          <tbody>
            {profile.branches.map((b, i) => (
              <tr key={i}>
                <td><Field aria-label="Branch name" value={b.name} onCommit={name => setBranch(i, { name })} /></td>
                <td><Field aria-label="City" value={b.city} onCommit={city => setBranch(i, { city })} /></td>
                <td><Field aria-label="Rooms" type="number" min={1} max={30} value={b.rooms} onCommit={v => setBranch(i, { rooms: Number(v) })} /></td>
                <td><Field aria-label="Therapists" type="number" min={1} max={40} value={b.therapists} onCommit={v => setBranch(i, { therapists: Number(v) })} /></td>
                {(['openMin', 'closeMin'] as const).map(k => (
                  <td key={k}>
                    <select aria-label={k === 'openMin' ? 'Opens' : 'Closes'} value={b[k]} onChange={e => setBranch(i, { [k]: Number(e.target.value) })}>
                      {[...new Set([...HOURS, b[k]])].sort((x, y) => x - y).map(m => <option key={m} value={m}>{timeText(m)}</option>)}
                    </select>
                  </td>
                ))}
                <td>{profile.branches.length > 1 && <button type="button" className="link" onClick={() => update({ branches: profile.branches.filter((_, j) => j !== i) })}>Remove</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {profile.branches.length < MAX_BRANCHES && (
        <button type="button" className="link" onClick={() => update({ branches: [...profile.branches, { ...profile.branches[0], name: `Branch ${profile.branches.length + 1}` }] })}>+ Add a branch</button>
      )}

      <h4>Service menu (sample prices, edit to match yours)</h4>
      <div className="prices">
        {catalog.menus.standard.flatMap(s => s.options.map(o => (
          <label key={s.id + o.duration}>{s.name} · {o.duration} min
            <span>₹<Field type="number" min={0} value={o.price} onCommit={v => update({ prices: { ...profile.prices, [`${s.id}:${o.duration}`]: Number(v) } })} /></span>
          </label>
        )))}
      </div>
      <div className="row">
        <button type="button" className="link" onClick={reset}>Reset to sample business</button>
        {founder && <button type="button" className="btn" onClick={() => exportConfig(profile)}>Export Tenant Config</button>}
      </div>
    </details>
  );
}
