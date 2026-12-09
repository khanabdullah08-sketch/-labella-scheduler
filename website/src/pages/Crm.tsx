import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';

const COLUMNS: [string, string][] = [['new', 'New'], ['demo_started', 'Demo Started'], ['demo_completed', 'Demo Completed'], ['call_booked', 'Call Booked'], ['qualified', 'Qualified'], ['won', 'Won'], ['lost', 'Lost']];
interface Lead { id: string; created_at: string; full_name: string; business_name: string; vertical: string; branch_count: number; phone: string; email: string; city: string; stage: string; source_campaign: string; notes: string; call_requested?: boolean; consent?: boolean; generated_tenant_json?: object; generated_catalog_json?: object }
interface Activity { id: string; created_at: string; event_type: string; metadata: Record<string, unknown> }
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function download(name: string, data: unknown) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* Founder pipeline. The PIN is checked on the server (CRM_ADMIN_PIN); nothing secret is in this page. */
export function Crm() {
  const [pin, setPin] = useState('');
  const [authed, setAuthed] = useState(false);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<{ lead: Lead; activities: Activity[] } | null>(null);
  const [filter, setFilter] = useState('all');

  const call = useCallback(async (body: object, key = pin) => {
    const res = await fetch('/api/crm-admin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin: key, ...body }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(res.status === 404 ? 'The CRM function is not deployed on this site.' : data.error || 'Request failed');
    return data;
  }, [pin]);

  const load = useCallback(async (key = pin) => {
    try { setLeads((await call({ action: 'list' }, key)).leads); setError(''); setAuthed(true); sessionStorage.setItem('cs-crm-pin', key); }
    catch (e) { setError((e as Error).message); setAuthed(false); sessionStorage.removeItem('cs-crm-pin'); }
  }, [call, pin]);

  useEffect(() => { const k = sessionStorage.getItem('cs-crm-pin'); if (k) { setPin(k); void load(k); } }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const select = async (id: string) => {
    try { setOpen(await call({ action: 'get', id })); setError(''); } catch (e) { setError((e as Error).message); }
  };
  const save = async (stage: string, notes: string) => {
    if (!open) return;
    try {
      const { lead } = await call({ action: 'update', id: open.lead.id, stage, notes });
      setLeads(l => l.map(x => (x.id === lead.id ? { ...x, ...lead } : x)));
      await select(lead.id);
    } catch (e) { setError((e as Error).message); }
  };

  const shown = useMemo(() => leads.filter(l => filter === 'all' || l.vertical === filter), [leads, filter]);

  if (!authed) {
    return (
      <section className="section"><div className="wrap crm-login">
        <h1>Founder CRM</h1>
        <form className="card" onSubmit={(e: FormEvent) => { e.preventDefault(); void load(pin); }}>
          <label>PIN<input type="password" value={pin} onChange={e => setPin(e.target.value)} autoComplete="current-password" required /></label>
          <button type="submit" className="btn primary">Open pipeline</button>
          {error && <p className="alert" role="alert">{error}</p>}
        </form>
      </div></section>
    );
  }

  return (
    <section className="section crm"><div className="wrap">
      <div className="row">
        <h1>Pipeline <small>{shown.length} leads</small></h1>
        <div className="row start">
          <div className="tabs" role="group" aria-label="Business type">
            {['all', 'spa', 'salon', 'clinic'].map(v => <button type="button" key={v} aria-pressed={filter === v} onClick={() => setFilter(v)}>{v === 'all' ? 'All' : v[0].toUpperCase() + v.slice(1)}</button>)}
          </div>
          <button type="button" className="btn" onClick={() => load()}>Refresh</button>
          <button type="button" className="btn" onClick={() => { sessionStorage.removeItem('cs-crm-pin'); setAuthed(false); setPin(''); setOpen(null); }}>Lock</button>
        </div>
      </div>
      {error && <p className="alert" role="alert">{error}</p>}
      <div className="board">
        {COLUMNS.map(([id, label]) => {
          const col = shown.filter(l => l.stage === id);
          return (
            <section key={id} className="col" aria-label={label}>
              <h2>{label} <span>{col.length}</span></h2>
              {col.map(l => (
                <button type="button" key={l.id} className={'lead' + (open?.lead.id === l.id ? ' on' : '')} onClick={() => select(l.id)}>
                  <b>{l.business_name || 'Unnamed'}</b>
                  <span>{l.full_name} · {l.vertical} · {l.branch_count} {l.branch_count === 1 ? 'branch' : 'branches'}</span>
                  <span>{when(l.created_at)}{l.call_requested ? ' · 📞 call requested' : ''}</span>
                </button>
              ))}
            </section>
          );
        })}
      </div>
      {open && <Detail key={open.lead.id + open.lead.stage} data={open} save={save} close={() => setOpen(null)} />}
    </div></section>
  );
}

function Detail({ data, save, close }: { data: { lead: Lead; activities: Activity[] }; save: (stage: string, notes: string) => void; close: () => void }) {
  const { lead, activities } = data;
  const [stage, setStage] = useState(lead.stage);
  const [notes, setNotes] = useState(lead.notes);
  const [show, setShow] = useState<'' | 'tenant' | 'catalog'>('');
  const slug = (lead.business_name || 'client').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'client';
  return (
    <aside className="detail" aria-label={`Lead ${lead.business_name}`}>
      <div className="row"><h2>{lead.business_name}</h2><button type="button" className="link" onClick={close}>Close</button></div>
      <p>{lead.full_name} · {lead.city || 'city unknown'} · {lead.vertical} · {lead.branch_count} branches · source: {lead.source_campaign || 'unknown'}</p>
      <p>{lead.phone && <a href={`tel:${lead.phone}`}>{lead.phone}</a>} {lead.email && <a href={`mailto:${lead.email}`}>{lead.email}</a>} {lead.consent ? '· consented' : ''}</p>
      <div className="fields">
        <label>Stage<select value={stage} onChange={e => setStage(e.target.value)}>{COLUMNS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label>Notes<textarea rows={3} maxLength={4000} value={notes} onChange={e => setNotes(e.target.value)} /></label>
      </div>
      <div className="row start">
        <button type="button" className="btn primary" onClick={() => save(stage, notes)}>Save</button>
        <button type="button" className="btn" onClick={() => setShow(show === 'tenant' ? '' : 'tenant')}>{show === 'tenant' ? 'Hide' : 'View'} tenant.json</button>
        <button type="button" className="btn" onClick={() => setShow(show === 'catalog' ? '' : 'catalog')}>{show === 'catalog' ? 'Hide' : 'View'} catalog.json</button>
        <button type="button" className="btn" disabled={!lead.generated_tenant_json} onClick={() => { download('tenant.json', lead.generated_tenant_json); setTimeout(() => download('catalog.json', lead.generated_catalog_json), 300); }}>Export configs</button>
      </div>
      <p className="muted-note">To onboard: put both files in a folder, then run <code>npm run import-demo -- ./that-folder {slug}</code> inside <code>website/</code>.</p>
      {show && <pre className="json" tabIndex={0}>{JSON.stringify(show === 'tenant' ? lead.generated_tenant_json : lead.generated_catalog_json, null, 2)}</pre>}
      <h3>Activity</h3>
      <ul className="activity">{activities.map(a => <li key={a.id}><time>{when(a.created_at)}</time> {a.event_type.replace(/_/g, ' ')} {Object.keys(a.metadata).length ? <small>{JSON.stringify(a.metadata)}</small> : null}</li>)}</ul>
    </aside>
  );
}
