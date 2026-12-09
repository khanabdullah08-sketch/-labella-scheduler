import type { Vertical } from './demo/tenant.ts';

export interface Landing {
  path: string; name: string; h1: string; lead: string; words: string;
  pains: { title: string; text: string; status: string }[];
  steps: [string, string][];
}

/* Status wording matches the site's other pages: only what ships today is "Live". */
export const LANDING: Record<Vertical, Landing> = {
  spa: {
    path: '/spas', name: 'Spas & Wellness Centres',
    h1: 'Every room, therapist and cleaning gap on one console',
    lead: 'For spa and wellness chains where a treatment needs a room and a therapist at the same moment.',
    words: 'Centres, rooms and therapists.',
    pains: [
      { title: 'Room and therapist pairing', text: 'A time is offered only when a room and a therapist are both free, so nobody is double-booked.', status: 'Live' },
      { title: '15-minute cleaning gaps', text: 'Hold a gap after every session so the next guest never meets an unready room. Set per centre; the demo uses fifteen minutes.', status: 'Configurable · demo preview' },
      { title: 'Linen and oil consumption', text: 'See linen sets and oils used by each finished treatment, and when a centre should reorder.', status: 'Roadmap preview' },
    ],
    steps: [['Book', 'Website, desk or WhatsApp land on one grid.'], ['Run the floor', 'Rooms show who is in session and the minutes left.'], ['Clean and turn', 'Soiled linen is tracked from session end to wash.'], ['Compare', 'Utilisation and revenue in ₹ by centre.']],
  },
  salon: {
    path: '/salons', name: 'Salons & Salon Chains',
    h1: 'Chairs full, queues clear, commissions correct',
    lead: 'For salons and salon chains juggling appointments, walk-ins and a team paid on service and retail.',
    words: 'Branches, chairs and stylists.',
    pains: [
      { title: 'Chair utilisation', text: 'See which chairs and hours sit empty across branches, and fill them with offers.', status: 'Live' },
      { title: 'Walk-ins and appointments in one queue', text: 'One list shows who is next, on which chair, with which stylist, so walk-ins stop colliding with bookings.', status: 'Queue preview' },
      { title: 'Stylist service and retail commissions', text: 'Commission from services and retail sales worked out per stylist from the same bookings.', status: 'Roadmap preview' },
    ],
    steps: [['Publish your menu', 'Colour, keratin, cuts and bridal packages, priced in ₹.'], ['Seat guests', 'Appointments and walk-ins share the chair queue.'], ['Upsell at the chair', 'Add-ons raise the bill and are recorded.'], ['Pay the team', 'Service and retail commission per stylist.']],
  },
  clinic: {
    path: '/clinics', name: 'Aesthetic & Skin Clinics',
    h1: 'Courses, consent and procedure rooms, kept in order',
    lead: 'For aesthetic and skin clinics running multi-session courses, shared machines and regulated records.',
    words: 'Clinics, procedure suites and practitioners.',
    pains: [
      { title: 'Multi-session courses with 28-day intervals', text: 'Track session three of six and when the next visit is due, per client.', status: 'Course tracker preview' },
      { title: 'Laser machine and doctor, booked together', text: 'One laser and one doctor are allocated as a pair, in any suite, so they cannot be double-booked.', status: 'Live allocation · machine lock preview' },
      { title: 'Digital consent and visit logs', text: 'Signed procedure consent shows before a visit starts, with a before-and-after log for each visit.', status: 'Consent preview' },
      { title: 'Batch, expiry and GST billing', text: 'Stock by batch and expiry date, and GST-ready billing for every procedure.', status: 'GST billing live · batch tracking roadmap' },
    ],
    steps: [['Plan the course', 'Six visits, about 28 days apart.'], ['Consent first', 'Digital consent before the procedure.'], ['Lock the machine', 'Laser and doctor reserved together.'], ['Bill with GST', 'A GST-ready summary for your accountant.']],
  },
};
