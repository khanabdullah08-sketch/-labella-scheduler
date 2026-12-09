/* Deterministic intent + entity parser. No network, no keys. */
import { DEFAULT_PROFILE, MAX_BRANCHES, cleanText, type Category, type Profile, type ProfileBranch } from '../demo/tenant.ts';

export type Section = 'customise' | 'scheduler' | 'whatsapp' | 'dashboard' | 'inventory';
export interface Result { reply: string; patch?: Partial<Profile>; section?: Section; view?: 'simple' | 'pro'; go?: '/contact' | '/platform' }

const WORDS: Record<string, number> = { a: 1, one: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const num = (v: string) => WORDS[v.toLowerCase()] ?? Number(v);
const NUM = '(\\d{1,3}|a|one|single|two|three|four|five|six|seven|eight|nine|ten)';
const PLACE_WORD = '(?:branch(?:es)?|locations?|outlets?|cent(?:re|er)s?|studios?|spas?|salons?|stores?)';

const CITIES = ['New Delhi', 'Delhi', 'Gurugram', 'Gurgaon', 'Noida', 'Mumbai', 'Pune', 'Bengaluru', 'Bangalore', 'Hyderabad', 'Chennai',
  'Kolkata', 'Ahmedabad', 'Jaipur', 'Chandigarh', 'Lucknow', 'Indore', 'Goa', 'Kochi', 'Surat', 'Dehradun'];
const AREAS: Record<string, string[]> = {
  Delhi: ['South Extension', 'Connaught Place', 'Saket', 'Defence Colony', 'Vasant Kunj', 'Rajouri Garden', 'Greater Kailash', 'Dwarka'],
  Mumbai: ['Bandra', 'Juhu', 'Powai', 'Lower Parel', 'Andheri', 'Colaba', 'Worli', 'Thane'],
  Bengaluru: ['Indiranagar', 'Koramangala', 'Whitefield', 'Jayanagar', 'HSR Layout', 'Hebbal', 'JP Nagar', 'MG Road'],
};
const GENERIC = ['Central', 'North', 'South', 'East', 'West', 'Riverside', 'Market', 'Garden'];

function clock(h: string, m: string | undefined, ap: string | undefined, isClose: boolean): number | null {
  let hour = Number(h);
  if (hour > 24 || Number(m ?? 0) > 59) return null;
  const a = ap?.toLowerCase().replace(/\./g, '');
  if (a === 'pm' && hour < 12) hour += 12;
  else if (a === 'am' && hour === 12) hour = isClose ? 24 : 0;
  else if (!a && isClose && hour <= 12) hour += 12;
  return hour * 60 + Number(m ?? 0);
}

export function parseHours(text: string): { openMin: number; closeMin: number } | null {
  const t = text.replace(/\bnoon\b/gi, '12 pm').replace(/\bmidnight\b/gi, '12 am');
  const T = '(\\d{1,2})(?:[:.](\\d{2}))?\\s*([ap]\\.?m\\.?)?';
  const m = t.match(new RegExp(`(?:open|hours?|timings?|from)\\D{0,14}?${T}\\s*(?:to|till|until|-|–)\\s*${T}`, 'i'))
    ?? t.match(new RegExp(`\\b(\\d{1,2})(?:[:.](\\d{2}))?\\s*([ap]\\.?m\\.?)\\s*(?:to|till|until|-|–)\\s*${T}`, 'i'));
  if (!m) return null;
  const openMin = clock(m[1], m[2], m[3], false), closeMin = clock(m[4], m[5], m[6], true);
  return openMin !== null && closeMin !== null && closeMin > openMin && closeMin <= 1470 ? { openMin, closeMin } : null;
}

function parseName(text: string): string | null {
  const m = text.match(/(?:\bcalled\b|\bnamed\b|\bname is\b|\bwe(?:\s+are|'re|’re)\b(?!\s+(?:a|an|in|open)\b))\s+(.+)/i);
  if (!m) return null;
  let name = m[1].split(/[,;!?]|\.(?:\s|$)|\s+(?=(?:in|at|open|with|from|and we|we|which|that|located|based|timings?|hours?)\b)/i)[0];
  name = cleanText(name.replace(/^["“]|["”]$/g, ''));
  if (!name) return null;
  return name === name.toLowerCase() ? name.replace(/\b\p{L}/gu, c => c.toUpperCase()) : name;
}

function findCities(text: string): string[] {
  const found: [number, string][] = [];
  let rest = text;
  for (const c of CITIES) {
    const m = new RegExp(`\\b${c}\\b`, 'i').exec(rest);
    if (!m) continue;
    found.push([m.index, c]);
    rest = rest.slice(0, m.index) + ' '.repeat(c.length) + rest.slice(m.index + c.length);
  }
  return found.sort((a, b) => a[0] - b[0]).map(f => f[1]);
}

export function makeBranches(count: number, cities: string[], current: ProfileBranch[]): ProfileBranch[] {
  const used: Record<string, number> = {};
  return Array.from({ length: count }, (_, i) => {
    const base = current[i] ?? current[0] ?? DEFAULT_PROFILE.branches[0];
    const city = cities.length ? cities[i % cities.length] : base.city;
    if (!cities.length && current[i]) return { ...current[i] };
    const key = /delhi/i.test(city) ? 'Delhi' : /bengaluru|bangalore/i.test(city) ? 'Bengaluru' : city;
    const n = used[key] ?? 0;
    used[key] = n + 1;
    const name = AREAS[key]?.[n] ?? `${city} ${GENERIC[n % GENERIC.length]}`;
    return { ...base, city, name };
  });
}

/** Pull business details out of free text. Returns null when nothing was recognised. */
export function parseBusiness(text: string, current: Profile): { patch: Partial<Profile>; said: string[] } | null {
  const patch: Partial<Profile> = {};
  const said: string[] = [];
  const name = parseName(text);
  if (name) { patch.name = name; said.push(name); }
  const rest = name ? text.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ' ') : text;

  let category: Category | undefined;
  if (/\bclinics?\b|dermat|aesthetic|\bskin\b|\blaser\b/i.test(rest)) category = 'clinic';
  else if (/\bsalons?\b|\bhair\b|\bbeauty parlou?r/i.test(rest)) category = 'salon';
  else if (/\bwellness (?:studio|cent)|ayurved|\byoga\b|physio/i.test(rest)) category = 'wellness';
  else if (/\bspas?\b/i.test(rest)) category = 'spa';
  if (category && category !== current.category) { patch.category = category; patch.prices = {}; said.push(`${category} menu`); }

  const count = rest.match(new RegExp(`\\b${NUM}[\\s-]*(?:[a-z]+\\s)?${PLACE_WORD}\\b`, 'i'));
  const rooms = rest.match(new RegExp(`\\b${NUM}\\s*(?:treatment |therapy )?(?:rooms?|chairs?)\\b`, 'i'));
  const staff = rest.match(new RegExp(`\\b${NUM}\\s*(?:therapists?|stylists?|staff)\\b`, 'i'));
  const cities = findCities(rest);
  const hours = parseHours(rest);

  let branches = current.branches.map(b => ({ ...b }));
  let changed = false;
  let n = count ? Math.max(1, num(count[1])) : 0;
  if (!n && cities.length > 1) n = cities.length;
  if (n || cities.length) {
    const wanted = Math.min(MAX_BRANCHES, n || branches.length);
    branches = makeBranches(wanted, cities, branches);
    said.push(`${wanted} ${wanted === 1 ? 'branch' : 'branches'}${cities.length ? ' in ' + cities.join(' and ') : ''}`);
    changed = true;
  }
  if (rooms) { branches = branches.map(b => ({ ...b, rooms: num(rooms[1]), therapists: staff ? num(staff[1]) : num(rooms[1]) + 1 })); said.push(`${num(rooms[1])} rooms each`); changed = true; }
  else if (staff) { branches = branches.map(b => ({ ...b, therapists: num(staff[1]) })); said.push(`${num(staff[1])} therapists each`); changed = true; }
  if (hours) {
    branches = branches.map(b => ({ ...b, ...hours }));
    const f = (m: number) => `${Math.floor(m / 60) % 12 || 12}${m % 60 ? ':' + String(m % 60).padStart(2, '0') : ''} ${Math.floor(m / 60) % 24 >= 12 ? 'PM' : 'AM'}`;
    said.push(`open ${f(hours.openMin)} to ${f(hours.closeMin)}`);
    changed = true;
  }
  if (changed) patch.branches = branches;
  return said.length ? { patch, said } : null;
}

const spoken = (n: number) => Object.keys(WORDS).slice(2).find(w => WORDS[w] === n) ?? (n === 1 ? 'single' : String(n));

export function parseCommand(input: string, current: Profile): Result {
  const text = input.trim().slice(0, 400);
  const low = text.toLowerCase();

  if (/simulate|chain/.test(low) && !/called|named/.test(low)) {
    const n = Math.min(MAX_BRANCHES, Math.max(2, num(low.match(new RegExp(`${NUM}[\\s-]*branch`))?.[1] ?? '3')));
    const cities = findCities(text);
    const branches = makeBranches(n, cities.length ? cities : ['Delhi', 'Mumbai', 'Bengaluru'], current.branches);
    return { reply: `Right away. I have configured a ${spoken(n)}-centre chain for you. The scheduler and owner view now cover all ${spoken(n)}.`, patch: { branches }, section: 'dashboard', view: 'pro' };
  }
  if (/\b(book|schedule|arrange|request)\b.*\bdemo\b|\bcontact\b|talk to (?:someone|sales)|get started/.test(low))
    return { reply: 'Certainly. Opening the demonstration request now. Any set-up you have made here will accompany it.', go: '/contact' };
  if (/whats ?app/.test(low)) return { reply: 'Certainly. Here is the WhatsApp concierge. Do tap the suggested message and watch the schedule update.', section: 'whatsapp' };

  const business = /^(?:show|open|test|take me)\b/.test(low) ? null : parseBusiness(text, current);
  if (business) {
    const { patch, said } = business;
    const count = (patch.branches ?? current.branches).length;
    const hours = said.find(x => x.startsWith('open '));
    return {
      reply: `Right away. I have configured a ${spoken(count)}-centre ${patch.category ?? current.category} profile for ${patch.name ?? current.name}${hours ? ', ' + hours : ''}. The previews now reflect it, with sample prices you may adjust.`,
      patch, section: 'scheduler',
    };
  }
  if (/customi[sz]e|my (?:spa|salon|business|studio)/.test(low))
    return { reply: 'With pleasure. May I have your business name, city, number of centres and opening hours? You may also edit the details below.', section: 'customise' };
  if (/dashboard|revenue|utili[sz]|owner|report|earning/.test(low)) {
    const pro = /\bpro\b|compare|comparison|peak|retention|therapist/.test(low);
    return { reply: pro ? 'Certainly. Displaying branch revenue comparisons now.' : 'Certainly. Displaying today’s bookings, utilisation and revenue, using sample data.', section: 'dashboard', view: pro ? 'pro' : 'simple' };
  }
  if (/inventory|stock|oil|linen|gst|account|financ/.test(low)) return { reply: 'Of course. Inventory and finance are still on our roadmap. This preview shows how they are intended to work.', section: 'inventory' };
  if (/schedul|calendar|slot|room|\bbook/.test(low)) return { reply: 'Certainly. Here is the scheduler. Choose a centre and treatment, then any free time.', section: 'scheduler' };
  if (/price|pricing|cost|how much/.test(low)) return { reply: 'Pricing depends on your set-up, so we confirm it during a live demonstration. Simply say “book a demo” when ready.' };
  if (/module|platform|what (?:can|do) you|feature/.test(low)) return { reply: 'Certainly. There are six modules, with inventory and finance still on the roadmap. Allow me to show you.', go: '/platform' };
  return { reply: 'I am afraid I did not quite follow. You might say: I run a 2-branch spa in Delhi called Aura, open 10 AM to 9 PM.' };
}
