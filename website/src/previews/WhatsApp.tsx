import { useEffect, useMemo, useRef, useState } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { findSlot, offList, timeText, inr, WA_ID, type Booking } from '../demo/schedule.ts';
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

/* step: set by the walkthrough (1 guest asks for menu and location, 2 reply, 3 guest asks to book, 4 confirmation);
   the stage narrates, so Jarvis stays quiet */
const mapsLink = (q: string) => `https://maps.google.com/?q=${encodeURIComponent(q)}`;
function Msg({ text }: { text: string }) {
  const [before, url] = text.split(/(https:\/\/maps\.google\.com\/\S+)/);
  return <>{before}{url && <a href={url} target="_blank" rel="noopener noreferrer">Open in Google Maps</a>}</>;
}
export function WhatsApp({ step }: { step?: number }) {
  const auto = step !== undefined;
  const { profile, tenant, catalog, bookings, setBookings, setBranchId, setHighlight, shifts, staff, vocab, log } = useDemo();
  const jarvis = useJarvis();
  const announce = (t: string) => { if (!auto) jarvis.announce(t); };
  const branch = catalog.branches[0];
  const therapists = profile.branches[0].therapists;
  const menu = catalog.menus[branch.menu];
  const mine = bookings.find(b => b.id === WA_ID);
  const off = offList(shifts, branch.id, therapists);
  // fixed when the business changes, so the first message does not rewrite itself after a reschedule
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const greeting = useMemo(() => `Hi${auto ? '' : ' Priya'}, this is ${tenant.brand.name} ${branch.shortName}. ${mine && !auto ? `Your ${mine.service} is at ${timeText(mine.start)} today.` : 'How can I help?'}`, [catalog]);
  const [chat, setChat] = useState<{ me: boolean; text: string }[]>([]);
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => setChat([]), [catalog]);
  useEffect(() => { if (end.current) end.current.scrollTop = end.current.scrollHeight; }, [chat]);

  const nearestFree = (want: number, duration: number) => {
    for (let d = 0; d <= 720; d += 30) for (const t of [want + d, want - d]) if (findSlot(bookings, branch, therapists, t, duration, mine?.serviceId ?? menu[0].id, WA_ID, off).ok) return t;
    return null;
  };
  const place = (b: Omit<Booking, 'room' | 'therapist'>): string => {
    const slot = findSlot(bookings, branch, therapists, b.start, b.end - b.start, b.serviceId, WA_ID, off);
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
    log(`${mine ? 'WhatsApp concierge moved' : 'WhatsApp concierge booked'} ${b.service} to ${timeText(b.start)}`, b.start, 'WhatsApp concierge');
    if (!mine) return `Confirmed ✅\n${branch.shortName} | Priya | ${b.service} | ${b.end - b.start} min | ${timeText(b.start)}\n${vocab.unit} ${slot.room} with ${staff(slot.therapist)}.`;
    return `Done. ${b.service} is now at ${timeText(b.start)} in ${vocab.unit} ${slot.room} with ${staff(slot.therapist)}.`;
  };

  const answer = (raw: string): string => {
    const low = raw.toLowerCase();
    const named = menu.find(s => low.includes(s.name.toLowerCase()) || low.includes(s.id.split('_')[0]));
    // a service name can hold digits ("6-Session Course"): only the rest of the message holds the time
    const found = times(named ? low.replace(named.name.toLowerCase(), ' ') : low);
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
    if (/menu|location|map|address|where|direction/.test(low))
      return `${menu.slice(0, 3).map(s => `${s.name}: ${inr(s.options[0].price)}`).join('\n')}\n📍 ${branch.shortName}, ${branch.city}\n${mapsLink(`${tenant.brand.name} ${branch.shortName} ${branch.city}`)}`;
    if (/price|cost|how much/.test(low)) return menu.slice(0, 4).map(s => `${s.name}: ${inr(s.options[0].price)}`).join('\n');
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
    const ask = 'Hi! Could I see your menu and where you are located?';
    const book = `Book ${menu[0].name} today at 5 PM`;
    if (step === 1) setChat([{ me: true, text: ask }]);
    if (step === 2) setChat([{ me: true, text: ask }, { me: false, text: answer(ask) }]);
    if (step === 3) setChat(c => [...c, { me: true, text: book }]);
    if (step === 4) sendRef.current(book);
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps
  const to = mine && mine.start >= 1080 ? mine.start - 60 : 1080;
  const suggestions = mine
    ? [`Reschedule my ${timeText(mine.start).replace(':00', '')} ${mine.service} to ${timeText(to).replace(':00', '')}`, 'Cancel my booking', 'Show me the menu and location']
    : [`Book a ${menu[0].name} at 5 PM`, 'Show me the menu and location'];

  return (
    <Frame id="whatsapp" title="AI WhatsApp Concierge" note="A sandbox: no real messages are sent. Changes appear on the schedule." badge="Live Interactive Preview">
      <div className="phone">
        <div className="phone-bar"><strong>{tenant.brand.name}</strong><span>Concierge sandbox</span></div>
        <div className="phone-chat" ref={end} aria-live="polite">
          <p>{greeting}</p>
          {chat.map((m, i) => <p key={i} className={m.me ? 'me' : ''}><Msg text={m.text} /></p>)}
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
