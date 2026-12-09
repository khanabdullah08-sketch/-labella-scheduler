/* Pure module (no React, no DOM): visitor profile -> real tenant.json + catalog.json.
   The shapes match tenants/<slug>/ and pass the validator in ../scripts/build.mjs. */

export type Category = 'spa' | 'salon' | 'wellness' | 'clinic';
export type Vertical = 'spa' | 'salon' | 'clinic';
export interface ProfileBranch { name: string; city: string; rooms: number; therapists: number; openMin: number; closeMin: number }
export interface Profile {
  name: string;
  category: Category;
  color: string;
  branches: ProfileBranch[];
  prices: Record<string, number>; // visitor overrides, keyed "serviceId:duration"
}
export interface Option { duration: number; price: number }
export interface Service { id: string; cat: string; name: string; desc: string; options: Option[] }
export interface Branch {
  id: string; name: string; shortName: string; city: string; phone: string; address: string;
  rooms: number; menu: string; openMin: number; closeMin: number;
}
export interface Catalog { menuNames: Record<string, string>; branches: Branch[]; menus: Record<string, Service[]> }

export const CATEGORY_LABEL: Record<Category, string> = { spa: 'Spa', salon: 'Salon', wellness: 'Wellness studio', clinic: 'Aesthetic & skin clinic' };
export const verticalOf = (c: Category): Vertical => (c === 'salon' ? 'salon' : c === 'clinic' ? 'clinic' : 'spa');
export const categoryOf = (v: Vertical): Category => v;
export const VERTICAL_LABEL: Record<Vertical, string> = { spa: 'Spa / Wellness centre', salon: 'Salon', clinic: 'Aesthetic / Skin clinic' };

/** The words each business type uses on screen and in Jarvis's narration. */
export const VOCAB: Record<Vertical, { centre: string; centres: string; unit: string; units: string; staff: string; staffs: string }> = {
  spa: { centre: 'centre', centres: 'centres', unit: 'Room', units: 'rooms', staff: 'therapist', staffs: 'therapists' },
  salon: { centre: 'branch', centres: 'branches', unit: 'Chair', units: 'chairs', staff: 'stylist', staffs: 'stylists' },
  clinic: { centre: 'clinic', centres: 'clinics', unit: 'Suite', units: 'suites', staff: 'practitioner', staffs: 'practitioners' },
};
export const MAX_BRANCHES = 8;

const s = (id: string, cat: string, name: string, desc: string, ...o: [number, number][]): Service =>
  ({ id, cat, name, desc, options: o.map(([duration, price]) => ({ duration, price })) });

export const MENUS: Record<Category, Service[]> = {
  spa: [
    s('swedish', 'Massage', 'Swedish Massage', 'Long, flowing strokes for full-body relaxation.', [60, 2800], [90, 3900]),
    s('deep_tissue', 'Massage', 'Deep Tissue Massage', 'Firm pressure for stubborn muscle tension.', [60, 3400], [90, 4800]),
    s('aroma', 'Massage', 'Aromatherapy Massage', 'Essential-oil massage chosen to suit the guest.', [60, 3200], [90, 4500]),
    s('abhyanga', 'Ayurveda', 'Abhyanga', 'Traditional warm-oil Ayurvedic massage.', [60, 3200]),
    s('couple', 'Massage', 'Couple Suite Massage', 'Side-by-side massage for two in a private suite.', [90, 7200]),
    s('potli', 'Ayurveda', 'Herbal Potli Therapy', 'Warm herbal compress with medicated oil.', [75, 3900]),
    s('body_polish', 'Body', 'Body Polish', 'Exfoliation and hydration for smooth skin.', [45, 2400]),
    s('facial', 'Face', 'Classic Facial', 'Cleanse, exfoliate, massage and mask.', [60, 2500]),
  ],
  salon: [
    s('haircut', 'Hair', 'Precision Haircut', 'Consultation, wash, cut and finish.', [45, 900]),
    s('colour', 'Hair', 'Balayage & Global Colour', 'Hand-painted or full-length colour with aftercare.', [150, 6500]),
    s('keratin', 'Hair', 'Keratin Ritual', 'Smoothing treatment for frizz-free, glossy hair.', [150, 5500]),
    s('hair_spa', 'Hair', 'Hair Spa', 'Deep conditioning with scalp massage.', [60, 1600]),
    s('bridal', 'Bridal', 'Bridal Package', 'Hair, make-up and skin preparation for the big day.', [240, 18000]),
    s('mani_pedi', 'Nails', 'Manicure & Pedicure', 'Shape, cuticle care, scrub and polish.', [75, 1500]),
  ],
  clinic: [
    s('laser', 'Laser', 'Laser Hair Reduction (6-Session Course)', 'Priced per visit; a course is six visits about 28 days apart.', [30, 3000]),
    s('hydrafacial', 'Face', 'HydraFacial MD', 'Cleanse, exfoliate, extract and hydrate.', [45, 6500]),
    s('peel', 'Peel', 'Chemical Peel Protocol', 'Supervised peel with a written aftercare plan.', [30, 4500]),
    s('prp', 'Procedure', 'PRP Hair Restoration', 'Platelet-rich plasma session for thinning hair.', [60, 9000]),
  ],
  wellness: [
    s('swedish', 'Massage', 'Swedish Massage', 'Long, flowing strokes for full-body relaxation.', [60, 2600], [90, 3600]),
    s('abhyanga', 'Ayurveda', 'Abhyanga', 'Traditional warm-oil Ayurvedic massage.', [60, 3000]),
    s('shirodhara', 'Ayurveda', 'Shirodhara', 'A steady stream of warm oil on the forehead.', [45, 2800]),
    s('reflexology', 'Therapy', 'Foot Reflexology', 'Pressure-point therapy for the feet.', [45, 1500]),
    s('physio', 'Therapy', 'Recovery Session', 'Guided stretching and muscle release.', [60, 2200]),
    s('facial', 'Face', 'Classic Facial', 'Cleanse, exfoliate, massage and mask.', [60, 2200]),
  ],
};

/* Names are later shown by the scheduler, so characters that could break its HTML are dropped here. */
export const cleanText = (v: unknown, max = 40): string =>
  String(v ?? '').replace(/'/g, '’').replace(/[^\p{L}\p{M}\p{N} &.,()’/-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, max);

const clamp = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

export const DEFAULT_PROFILE: Profile = {
  name: 'Aura Wellness',
  category: 'spa',
  color: '#2F6F5E',
  prices: {},
  branches: [
    { name: 'South Extension', city: 'New Delhi', rooms: 6, therapists: 7, openMin: 600, closeMin: 1260 },
    { name: 'CyberHub', city: 'Gurugram', rooms: 5, therapists: 6, openMin: 600, closeMin: 1260 },
  ],
};

export function sanitizeProfile(p: Partial<Profile> | null | undefined): Profile {
  const d = DEFAULT_PROFILE;
  const list = Array.isArray(p?.branches) && p.branches.length ? p.branches : d.branches;
  const branches = list.slice(0, MAX_BRANCHES).map((b, i) => {
    const openMin = clamp(b?.openMin, 0, 1380, 600);
    let closeMin = clamp(b?.closeMin, 0, 1470, 1260);
    if (closeMin < openMin + 60) closeMin = Math.min(1470, openMin + 60);
    return {
      name: cleanText(b?.name, 30) || `Branch ${i + 1}`,
      city: cleanText(b?.city, 30) || 'City to be confirmed',
      rooms: clamp(b?.rooms, 1, 30, 5),
      therapists: clamp(b?.therapists, 1, 40, 6),
      openMin, closeMin,
    };
  });
  const prices: Record<string, number> = {};
  for (const [k, v] of Object.entries(p?.prices ?? {})) if (/^[a-z_]+:\d+$/.test(k)) prices[k] = clamp(v, 0, 999999, 0);
  return {
    name: cleanText(p?.name) || d.name,
    category: p?.category && Object.hasOwn(MENUS, p.category) ? p.category : d.category,
    color: /^#[0-9a-f]{6}$/i.test(p?.color ?? '') ? p!.color! : d.color,
    branches, prices,
  };
}

export const slugify = (name: string) =>
  name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '') || 'new-client';

/* mix a hex colour towards white (t>0) or black (t<0) */
const mix = (hex: string, t: number) => '#' + [1, 3, 5].map(i => {
  const c = parseInt(hex.slice(i, i + 2), 16);
  return Math.round(c + ((t > 0 ? 255 : 0) - c) * Math.abs(t)).toString(16).padStart(2, '0');
}).join('');

export function buildCatalog(p: Profile): Catalog {
  const used = new Set<string>();
  const branches = p.branches.map((b, i) => {
    let id = slugify(b.name).replace(/-/g, '_').slice(0, 16);
    if (used.has(id)) id = `${id}_${i + 1}`;
    used.add(id);
    return {
      id, name: `${p.name} ${b.name}`, shortName: b.name, city: b.city,
      phone: '910000000000', address: `${b.name}, ${b.city} (full address to be confirmed)`,
      rooms: b.rooms, menu: 'standard', openMin: b.openMin, closeMin: b.closeMin,
    };
  });
  const standard = MENUS[p.category].map(sv => ({
    ...sv, options: sv.options.map(o => ({ duration: o.duration, price: p.prices[`${sv.id}:${o.duration}`] ?? o.price })),
  }));
  return { menuNames: { standard: 'Standard Menu' }, branches, menus: { standard } };
}

export function buildTenant(p: Profile) {
  const slug = slugify(p.name);
  const prefix = (p.name.match(/\b[A-Za-z0-9]/g) ?? ['C', 'S']).join('').toUpperCase().slice(0, 3);
  const file = p.name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'Client';
  const cities = [...new Set(p.branches.map(b => b.city))].join(' & ');
  const c = p.color;
  const location = p.category === 'salon' ? ['Salon', 'Salons', 'salon'] : p.category === 'spa' ? ['Spa', 'Spas', 'spa'] : p.category === 'clinic' ? ['Clinic', 'Clinics', 'clinic'] : ['Studio', 'Studios', 'studio'];
  return {
    slug, status: 'demo', backend: 'v2', lang: 'en', timezone: 'Asia/Kolkata', defaultMenu: 'standard',
    features: { addons: true, roomAssign: true, adjustSession: true, memberships: false },
    brand: {
      name: p.name, tagline: CATEGORY_LABEL[p.category], themeColor: mix(c, -0.35), refPrefix: prefix + '-',
      calendarProdId: p.name, calendarUidDomain: slug, icsFilePrefix: file + '_Booking_', csvFilePrefix: slug + '_',
    },
    colors: {
      brand: { '50': mix(c, 0.95), '100': mix(c, 0.87), '200': mix(c, 0.72), '500': c, '600': mix(c, -0.18), '800': mix(c, -0.45), '900': mix(c, -0.62) },
      sand: { '50': '#faf9f7', '100': '#f2efea', '200': '#e3ddd3', '800': '#5b5348' },
    },
    seo: {
      title: `Book an Appointment | ${p.name}, ${cities}`,
      description: `Book your appointment at ${p.name} in ${cities}.`,
      ogTitle: `${p.name} — Book Online`,
      ogDescription: `Book online at ${p.name}.`,
    },
    labels: {
      location: location[0], locationPlural: location[1], branchWord: location[2],
      selectLocationTitle: `Choose Your ${location[0]}`, selectLocationSub: `Select the ${location[2]} nearest to you.`,
      serviceTitle: p.category === 'clinic' ? 'Choose Your Procedure' : 'Choose Your Treatment', serviceSub: p.category === 'clinic' ? 'Select a procedure from our menu.' : 'Select a treatment from our menu.', serviceSummary: p.category === 'clinic' ? 'Procedure' : 'Treatment',
    },
    locale: {
      currencySymbol: '₹', numberLocale: 'en-IN', countryCode: '91', dialCode: '+91', phonePattern: '[6-9]\\d{9}',
      phoneError: 'Please enter a valid 10-digit mobile number starting with 6, 7, 8 or 9.',
      phoneErrorStaff: 'Enter a valid 10-digit mobile number.',
    },
    rules: {
      openMin: Math.min(...p.branches.map(b => b.openMin)), closeMin: Math.max(...p.branches.map(b => b.closeMin)),
      slotStep: 30, bufferMins: 15, leadMins: 30, holdMinutes: 7, bookingDays: 14,
      therapistMax: Math.max(...p.branches.map(b => b.therapists)), digitalGstPercent: 0,
    },
  };
}
export type Tenant = ReturnType<typeof buildTenant>;
