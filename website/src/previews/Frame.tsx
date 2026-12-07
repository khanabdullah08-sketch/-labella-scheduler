import type { ReactNode } from 'react';
export function Frame({ id, title, note, badge = 'Live Interactive Preview', actions, children }:
  { id: string; title: string; note: string; badge?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="frame" id={id} aria-labelledby={id + '-title'}>
      <header>
        <div>
          <span className="badge live"><span className="dot" /> {badge}</span>
          <h3 id={id + '-title'}>{title}</h3>
          <p>{note}</p>
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}
