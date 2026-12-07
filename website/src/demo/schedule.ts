/* Sample-day engine. Slot rules mirror renderTimeSlots() in ../src/js/booking-form.js,
   with a therapist-availability check added. All bookings are generated sample data. */
import type { Catalog, Profile, Service } from './tenant.ts';

export interface Booking {
  id: string; branch: string; room: number; therapist: number; guest: string;
  serviceId: string; service: string; start: number; end: number; price: number;
}
export const THERAPISTS = ['Anita', 'Ravi', 'Meena', 'Sunil', 'Pooja', 'Imran', 'Neha', 'Joseph', 'Kavita', 'Arjun'];
export const therapistName = (i: number) => THERAPISTS[i % THERAPISTS.length] + (i >= THERAPISTS.length ? ` ${Math.floor(i / THERAPISTS.length) + 1}` : '');
const GUESTS = ['Aarav', 'Diya', 'Kabir', 'Isha', 'Vivaan', 'Sana', 'Rohan', 'Tara', 'Dev', 'Mira', 'Nikhil', 'Zoya'];
export const WA_ID = 'wa-guest';

export const timeText = (m: number) => {
  const h = Math.floor(m / 60) % 24, mm = m % 60;
  return `${h % 12 || 12}:${String(mm).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
};
export const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');

/** Minutes a room is held for cleaning after a session (tenant rules.bufferMins). */
export const CLEAN_GAP = 15;
const overlaps = (b: Booking, start: number, end: number) => start < b.end + CLEAN_GAP && end + CLEAN_GAP > b.start;
/** The sample day's "current time": 3:20 PM, kept inside the branch's hours. */
export const simNow = (b: { openMin: number; closeMin: number }) => Math.min(Math.max(920, b.openMin + 30), b.closeMin - 30);

/** First free room + therapist for the slot, or the reason there is none. */
export function checkSlot(list: Booking[], branch: { id: string; rooms: number; openMin: number; closeMin: number },
  therapists: number, start: number, duration: number, ignoreId?: string, off: number[] = []) {
  const end = start + duration;
  if (start < branch.openMin || end > branch.closeMin) return { ok: false as const, reason: 'outside opening hours' };
  const busy = list.filter(b => b.branch === branch.id && b.id !== ignoreId && overlaps(b, start, end));
  const room = Array.from({ length: branch.rooms }, (_, i) => i + 1).find(r => !busy.some(b => b.room === r));
  if (!room) return { ok: false as const, reason: 'every room is taken' };
  const therapist = Array.from({ length: therapists }, (_, i) => i).find(t => !off.includes(t) && !busy.some(b => b.therapist === t));
  if (therapist === undefined) return { ok: false as const, reason: 'no therapist is free' };
  return { ok: true as const, room, therapist };
}

export function sampleDay(catalog: Catalog, profile: Profile): Booking[] {
  const out: Booking[] = [];
  let seed = 7;
  const rand = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  catalog.branches.forEach((br, bi) => {
    const menu = catalog.menus[br.menu];
    const therapists = profile.branches[bi].therapists;
    const add = (sv: Service, start: number, guest: string, id: string) => {
      const o = sv.options[0];
      const slot = checkSlot(out, br, therapists, start, o.duration);
      if (!slot.ok) return;
      out.push({ id, branch: br.id, room: slot.room, therapist: slot.therapist, guest, serviceId: sv.id, service: sv.name, start, end: start + o.duration, price: o.price });
    };
    // the WhatsApp sandbox guest: a 4 PM booking at the first branch (or the middle of a day that has no 4 PM)
    if (bi === 0) {
      const sw = menu.find(m => m.id === 'swedish') ?? menu[0];
      const len = sw.options[0].duration;
      const at = 960 >= br.openMin && 960 + len <= br.closeMin ? 960 : br.openMin;
      add(sw, at, 'Priya (you)', WA_ID);
      add(sw, 1080, '', 'hold'); // keeps 6 PM free for the sandbox reschedule; removed below
    }
    const hours = (br.closeMin - br.openMin) / 60;
    const target = Math.round(Math.min(br.rooms, therapists) * hours * (0.46 + (bi % 3) * 0.08));
    for (let i = 0; i < target * 2 && out.filter(b => b.branch === br.id && b.id !== 'hold').length < target; i++) {
      const slots = Math.max(1, Math.floor((br.closeMin - br.openMin) / 30) - 1);
      const evening = rand(3) === 0 ? Math.max(0, Math.floor((1020 - br.openMin) / 30) + rand(6)) : rand(slots);
      add(menu[rand(menu.length)], br.openMin + Math.min(evening, slots - 1) * 30, GUESTS[rand(GUESTS.length)], `${br.id}-${i}`);
    }
  });
  return out.filter(b => b.id !== 'hold');
}

export function metrics(list: Booking[], branch: { id: string; rooms: number; openMin: number; closeMin: number }) {
  const mine = list.filter(b => b.branch === branch.id);
  const minutes = mine.reduce((n, b) => n + b.end - b.start, 0);
  return {
    count: mine.length,
    revenue: mine.reduce((n, b) => n + b.price, 0),
    minutes,
    capacity: branch.rooms * (branch.closeMin - branch.openMin),
    utilisation: Math.round((minutes / (branch.rooms * (branch.closeMin - branch.openMin))) * 100),
  };
}
