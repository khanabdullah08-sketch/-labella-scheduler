import { useDemo } from '../demo/DemoTenantContext.tsx';

/** Who changed or cancelled what, and when. In the demo it fills as you edit; a roadmap preview of the real console. */
export function AuditLog({ title = 'Edit & cancellation audit trail' }: { title?: string }) {
  const { audit } = useDemo();
  return (
    <div className="panel audit" id="audit">
      <h4>{title} <span className="chip">Roadmap preview</span></h4>
      {audit.length ? (
        <ol>{audit.slice(0, 6).map((a, i) => <li key={i}><time>{a.at}</time> <b>{a.who}</b> {a.text}</li>)}</ol>
      ) : <p className="muted-note">No changes yet. Edit or cancel a booking and it appears here.</p>}
    </div>
  );
}
