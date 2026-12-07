import { useEffect, useMemo, useRef, useState } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { checkSlot, therapistName, timeText, inr, WA_ID, type Booking } from '../demo/schedule.ts';
import { useJarvis } from '../jarvis/Jarvis.tsx';
import { Frame } from './Frame.tsx';

/* "6 pm", "6:30", "18:00" -> minutes; a bare 1-8 means afternoon */
function times(text: string): number[] {
  return [...text.matchAll(/\b(\d{1,2})(?:[:.](\d{2}))?\s*([ap]\.?m\.?)?(?!\s*-?\s*(?:min|hour))\b/gi)].map(m => {
    let h = Number(m[1]);
    const ap = m[3]?.[0].toLowerCase();
    if (ap === 'p' && h < 12) h += 12; else if (ap === 'a' && h === 12) h = 0; else if (!ap && h < 9) h += 12;
    return h * 60 + Number(m[2] ?? 0);
  }).filter(m => m < 1440);
}

/* step: set by the walkthrough (1 message arrives, 2 checking, 3 moved); the stage narrates, so Jarvis stays quiet */
const ASK = 'Can we move my 4 PM to 6 PM today?';
export function WhatsApp({ step }: { step?: number }) {
  const auto = step !== undefined;
  const { profile, tenant, catalog, bookings, setBookings, setBranchId, setHighlight, shifts } = useDemo();
  const jarvis = useJarvis();
  const announce = (t: string) => { if (!auto) jarvis.announce(t); };
  const branch = catalog.branches[0];
  const therapists = profile.branches[0].therapists;
  const menu = catalog.menus[branch.menu];
  const mine = bookings.find(b => b.id === WA_ID);
  const off = Array.from({ length: therapists }, (_, i) => i).filter(i => { const s = shifts[`${branch.id}:${i}`]; return s?.in === null || s?.out != null; });
  // fixed when the business changes, so the first message does not rewrite itself after a reschedule
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const greeting = useMemo(() => `Hi Priya, this is ${tenant.brand.name} ${branch.shortName}. ${mine ? `Your ${mine.service} is at ${timeText(mine.start)} today.` : 'How can I help?'}`, [catalog]);
  const [chat, setChat] = useState<{ me: boolean; text: string }[]>([]);
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => setChat([]), [catalog]);
  useEffect(() => { if (end.current) end.current.scrollTop = end.current.scrollHeight; }, [chat]);

  const nearestFree = (want: number, duration: number) => {
    for (let d = 0; d <= 720; d += 30) for (const t of [want + d, want - d]) if (checkSlot(bookings, branch, therapists, t, duration, WA_ID, off).ok) return t;
    return null;
  };
  const place = (b: Omit<Booking, 'room' | 'therapist'>): string => {
    const slot = checkSlot(bookings, branch, therapists, b.start, b.end - b.start, WA_ID, off);
    if (!slot.ok) {
      const alt = nearestFree(b.start, b.end - b.start);
      return `Sorry, ${timeText(b.start)} is not possible (${slot.reason}).${alt !== null ? ` The nearest free time is ${timeText(alt)}. Reply "move to ${timeText(alt)}" to take it.` : ''}`;
    }
    const next = { ...b, room: slot.room, therapist: slot.therapist };
    setBookings(list => [...list.filter(x => x.id !== WA_ID), next]);
    setBranchId(branch.id);
    setHighlight(WA_ID);
    const short = (m: number) => timeText(m).replace(':00', '');
    announce(mine ? `Schedule updated. Your ${short(mine.start)} session has been moved to ${short(b.start)}.` : `Schedule updated. Your session is booked for ${short(b.start)}.`);
    return `Done. ${b.service} is now at ${timeText(b.start)} in Room ${slot.room} with ${therapistName(slot.therapist)}.`;
  };

  const answer = (raw: string): string => {
    const low = raw.toLowerCase();
    const found = times(low);
    const named = menu.find(s => low.includes(s.name.toLowerCase()) || low.includes(s.id.split('_')[0]));
    if (/\bcancel/.test(low)) {
      if (!mine) return 'You have no booking today.';
      setBookings(list => list.filter(x => x.id !== WA_ID));
      announce('Schedule updated. Your session has been cancelled.');
      return `Your ${timeText(mine.start)} ${mine.service} is cancelled. Would you like another time?`;
    }
    if (/resched|move|shift|change|push|postpone/.test(low)) {
      if (!mine) return 'I do not see a booking for you today. Say "book a Swedish massage at 6 PM".';
      if (!found.length) return 'What time would you like instead?';
      return place({ ...mine, start: found[found.length - 1], end: found[found.length - 1] + mine.end - mine.start });
    }
    if (/\bbook\b|appointment/.test(low)) {
      if (mine) return `You already have ${mine.service} at ${timeText(mine.start)}. Say "move to" a new time.`;
      const s = named ?? menu[0], o = s.options[0];
      if (!found.length) return `What time would you like for the ${s.name} (${o.duration} min, ${inr(o.price)})?`;
      return place({ id: WA_ID, branch: branch.id, guest: 'Priya (you)', serviceId: s.id, service: s.name, start: found[0], end: found[0] + o.duration, price: o.price });
    }
    if (/price|cost|how much|menu/.test(low)) return menu.slice(0, 4).map(s => `${s.name}: ${inr(s.options[0].price)}`).join('\n');
    if (/free|available|slot/.test(low)) {
      const t = nearestFree(found[0] ?? 1080, mine ? mine.end - mine.start : 60);
      return t === null ? 'We are fully booked today.' : `The closest free time is ${timeText(t)}.`;
    }
    return 'I can reschedule, cancel, book or share prices. Try "Move my booking to 6 PM".';
  };

  const send = (raw: string) => {
    if (!raw.trim()) return;
    const reply = answer(raw);
    setChat(c => (auto ? [...c, { me: false, text: reply }] : [...c, { me: true, text: raw.trim() }, { me: false, text: reply }]));
    setText('');
  };
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    if (step === 1) setChat([{ me: true, text: ASK }]);
    if (step === 2) setChat([{ me: true, text: ASK }, { me: false, text: 'Checking rooms and therapists for 6 PM…' }]);
    if (step === 3) sendRef.current('move to 6 PM');
  }, [step]);
  const to = mine && mine.start >= 1080 ? mine.start - 60 : 1080;
  const suggestions = mine
    ? [`Reschedule my ${timeText(mine.start).replace(':00', '')} ${mine.service} to ${timeText(to).replace(':00', '')}`, 'Cancel my booking']
    : [`Book a ${menu[0].name} at 5 PM`, 'What are your prices?'];

  return (
    <Frame id="whatsapp" title="AI WhatsApp Concierge" note="A sandbox: no real messages are sent. Changes appear on the schedule." badge="Live Interactive Preview">
      <div className="phone">
        <div className="phone-bar"><strong>{tenant.brand.name}</strong><span>Concierge sandbox</span></div>
        <div className="phone-chat" ref={end} aria-live="polite">
          <p>{greeting}</p>
          {chat.map((m, i) => <p key={i} className={m.me ? 'me' : ''}>{m.text}</p>)}
        </div>
        {!auto && <>
        <div className="pills light">{suggestions.map(s => <button type="button" key={s} onClick={() => send(s)}>{s}</button>)}</div>
        <form className="command" onSubmit={e => { e.preventDefault(); send(text); }}>
          <input value={text} onChange={e => setText(e.target.value)} placeholder="Type a message" aria-label="WhatsApp message" maxLength={200} />
          <button type="submit" className="btn primary">Send</button>
        </form>
        </>}
      </div>
    </Frame>
  );
}
