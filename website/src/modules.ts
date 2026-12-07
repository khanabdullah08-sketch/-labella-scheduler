export type Status = 'Live' | 'Active Rollout' | 'In Development · Roadmap';
export const MODULES: { id: string; name: string; status: Status; short: string; does: string; problem: string; who: string; connects: string }[] = [
  { id: 'scheduler', name: 'Smart Scheduler', status: 'Live', short: 'Rooms, therapists and online booking per branch.',
    does: 'Online and front-desk booking with branch hours, rooms, therapists, service durations and prices. Each business runs on its own branded configuration.',
    problem: 'Double-booked rooms, paper diaries and phone back-and-forth.', who: 'Guests, front desk and branch managers.',
    connects: 'Every booking feeds the dashboards, and its treatment will drive stock and accounting entries.' },
  { id: 'dashboard-simple', name: 'Business Dashboard · Simple', status: 'Live', short: 'Today’s bookings, utilisation and revenue.',
    does: 'One calm screen with daily bookings, room utilisation and revenue in ₹.', problem: 'End-of-day totals assembled by hand.',
    who: 'Owners and managers who want the answer in seconds.', connects: 'Reads directly from scheduler bookings and payments, so there is nothing to re-enter.' },
  { id: 'dashboard-pro', name: 'Business Dashboard · Pro', status: 'Live', short: 'Branch comparison, peaks and therapist load.',
    does: 'Branch-by-branch comparison, peak-hour occupancy, therapist efficiency and retention signals.', problem: 'No way to tell which centre, hour or team is under-used.',
    who: 'Multi-location owners and operations leads.', connects: 'Builds on the same booking data and points the concierge at guests worth contacting.' },
  { id: 'concierge', name: 'AI WhatsApp Concierge & Retention Engine', status: 'Active Rollout', short: 'Booking and follow-up where guests already are.',
    does: 'Handles booking and rescheduling requests on WhatsApp and prompts follow-ups to returning guests.', problem: 'Missed messages after hours and guests who quietly stop visiting.',
    who: 'Front desk teams and owners.', connects: 'Checks the live schedule before it offers a time, and updates the same booking record.' },
  { id: 'inventory', name: 'Inventory Management', status: 'In Development · Roadmap', short: 'Consumables deducted per treatment.',
    does: 'Planned: automatic deduction of oils, linen and kits per treatment, with reorder alerts by branch.', problem: 'Stock-outs and unexplained wastage.',
    who: 'Branch managers and purchasing.', connects: 'Will use completed bookings as the trigger for every stock movement.' },
  { id: 'finance', name: 'Financial & Accounting Sync', status: 'In Development · Roadmap', short: 'GST-ready summaries for your accountant.',
    does: 'Planned: GST-ready revenue summaries and export to accounting software.', problem: 'Month-end reconciliation across branches.',
    who: 'Owners and accountants.', connects: 'Will draw on the same payments the dashboards report.' },
];
export const statusClass = (s: Status) => (s === 'Live' ? 'live' : s === 'Active Rollout' ? 'rollout' : 'roadmap');
