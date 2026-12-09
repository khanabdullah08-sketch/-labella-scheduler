/* Demo actions shared by the guided tour and the buttons in the sandbox. */
import type { Booking } from './schedule.ts';
import { CLEAN_GAP, LATE_AFTER, findSlot, offList, shiftStart, simNow, staffName, timeText } from './schedule.ts';
import type { useDemo } from './DemoTenantContext.tsx';

type Demo = ReturnType<typeof useDemo>;

/** A fingerprint punch: marks the person present, unlocks their slots, flags lateness, logs it. */
export function punchIn(d: Demo, branchIndex: number, i: number, at?: number) {
  const br = d.catalog.branches[branchIndex], count = d.profile.branches[branchIndex].therapists;
  const now = at ?? simNow(br), start = shiftStart(i, count, br.openMin);
  const late = Math.max(0, now - start) > LATE_AFTER ? now - start : 0;
  const key = `${br.id}:${i}`, name = staffName(i, d.vertical);
  d.setShift(key, { in: now, out: null });
  d.addPunch({ key, at: now, name, late });
  d.log(`${name} punched in by fingerprint at ${timeText(now)}${late ? ` (${late} min late)` : ''}`, now, 'ZKTeco K40 Pro+');
  if (late) d.log(`Branch GM alerted: ${name} is ${late} min late`, now, 'Attendance');
}

/** Book the first free slot at or after `from`, for the named service. Returns the booking or null. */
export function bookFirst(d: Demo, branchIndex: number, serviceId: string, guest: string, id: string, from: number, who?: string, prep = 0, pair = false): Booking | null {
  const br = d.catalog.branches[branchIndex];
  const sv = d.catalog.menus[br.menu].find(s => s.id === serviceId) ?? d.catalog.menus[br.menu][0];
  const o = sv.options[0], count = d.profile.branches[branchIndex].therapists;
  const off = offList(d.shifts, br.id, count);
  for (let t = Math.ceil(from / 15) * 15; t + o.duration + prep <= br.closeMin; t += 15) {
    const slot = findSlot(d.bookings, br, count, t, o.duration + prep, sv.id, undefined, off);
    if (!slot.ok) continue;
    let extra: number | undefined;
    if (pair) { // a couple's suite needs a second therapist at the same time
      const taken: Booking = { id: 'tmp', branch: br.id, room: slot.room, therapist: slot.therapist, guest, serviceId: sv.id, service: sv.name, start: t, end: t + o.duration + prep, price: 0 };
      const second = findSlot([...d.bookings, taken], { ...br, rooms: br.rooms + 1 }, count, t, o.duration + prep, sv.id, undefined, off);
      if (!second.ok) continue;
      extra = second.therapist;
    }
    const b: Booking = { id, branch: br.id, room: slot.room, therapist: slot.therapist, extra, guest, serviceId: sv.id, service: prep ? `${sv.name} (+${prep} min prep)` : sv.name, start: t, end: t + o.duration + prep, price: o.price };
    d.setBookings(list => [...list, b]);
    d.setHighlight(id);
    d.log(`Created booking: ${guest}, ${sv.name} at ${timeText(t)}`, simNow(br), who);
    return b;
  }
  return null;
}

/** Add a paid extra to a booking and record it. */
export function addOn(d: Demo, id: string, extra: string, cost: number, who?: string) {
  const b = d.bookings.find(x => x.id === id);
  if (!b) return;
  d.setBookings(list => list.map(x => (x.id === id ? { ...x, price: x.price + cost, service: `${x.service} + ${extra}` } : x)));
  d.setHighlight(id);
  d.log(`Added ${extra} (+₹${cost.toLocaleString('en-IN')}) to ${b.guest || 'guest'}`, simNow(d.catalog.branches.find(br => br.id === b.branch)!), who);
}

/** A receptionist's edit: move later, hand to another person, or lengthen. Returns what happened, or null if it did not fit. */
export function editBooking(d: Demo, id: string, change: { later?: number; other?: boolean; extra?: number }, who: string, reason = ''): string | null {
  const b = d.bookings.find(x => x.id === id);
  if (!b) return null;
  const bi = d.catalog.branches.findIndex(br => br.id === b.branch), br = d.catalog.branches[bi], count = d.profile.branches[bi].therapists;
  const off = offList(d.shifts, br.id, count), rest = d.bookings.filter(x => x.id !== id);
  const start = b.start + (change.later ?? 0), end = b.end + (change.extra ?? 0) + (change.later ?? 0);
  const slot = findSlot(rest, br, count, start, end - start, b.serviceId, undefined, off);
  if (!slot.ok) return null;
  let therapist = b.therapist;
  if (change.other) {
    const free = Array.from({ length: count }, (_, i) => i).find(i => i !== b.therapist && !off.includes(i) && !rest.some(x => x.branch === br.id && x.therapist === i && start < x.end + CLEAN_GAP && end + CLEAN_GAP > x.start));
    if (free === undefined) return null;
    therapist = free;
  }
  const text = change.later ? `Moved ${b.guest} from ${timeText(b.start)} to ${timeText(start)}`
    : change.other ? `Switched ${b.guest} from ${staffName(b.therapist, d.vertical)} to ${staffName(therapist, d.vertical)}`
    : `Changed ${b.guest}'s session from ${b.end - b.start} to ${end - start} minutes`;
  d.setBookings(list => list.map(x => (x.id === id ? { ...x, start, end, therapist, room: slot.room } : x)));
  d.setHighlight(id);
  d.log(reason ? `${text} · reason: ${reason}` : text, simNow(br), who);
  return text;
}
