import { Cta, PageHead } from './shared.tsx';

const SOLUTIONS = [
  { title: 'Spa chains', text: 'Long treatments, limited rooms and therapists who must be free at the same time.', steps: [
    ['Guest books', 'Picks a centre, therapy and duration online, and sees only times that fit.'],
    ['Desk runs the day', 'Room view shows who is where, with walk-ins and phone bookings on the same grid.'],
    ['Manager closes', 'Payments by cash, UPI or card are totalled for the day.'],
    ['Owner compares', 'Utilisation and revenue by centre.']] },
  { title: 'Salons & wellness studios', text: 'Many short services, repeat guests and a busy phone.', steps: [
    ['Publish your menu', 'Services, durations and ₹ prices by branch.'],
    ['Take bookings anywhere', 'Online, at the desk, and through the WhatsApp concierge as it rolls out.'],
    ['Keep guests coming back', 'Spot lapsed regulars and expiring packages.'],
    ['Watch the quiet hours', 'See where capacity is going unused.']] },
  { title: 'Multi-location operators', text: 'One brand, several centres, different hours and teams.', steps: [
    ['Configure once', 'Brand and rules shared; hours, rooms and menus set per branch.'],
    ['Separate duties', 'Front-desk, manager and owner actions are kept apart.'],
    ['Add a branch', 'A new centre is a configuration change, not a new system.'],
    ['Review centrally', 'One dashboard across the chain.']] },
];

export function Solutions() {
  return (
    <>
      <PageHead title="Solutions" text="How the platform fits the way your business actually runs." />
      {SOLUTIONS.map((s, i) => (
        <section className={'section' + (i % 2 ? ' soft' : '')} key={s.title}>
          <div className="wrap">
            <h2>{s.title}</h2>
            <p className="intro">{s.text}</p>
            <ol className="cards four">{s.steps.map(([t, p]) => <li key={t}><h3>{t}</h3><p>{p}</p></li>)}</ol>
          </div>
        </section>
      ))}
      <Cta title="Bring your own workflow to the demo." />
    </>
  );
}
