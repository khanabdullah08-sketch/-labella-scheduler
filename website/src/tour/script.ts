/* Pure module: the six stages' narration, timing and auto-advance rules. Keep every clip under 350 characters:
   /api/jarvis-speak rejects anything over 400. */
import type { Catalog } from '../demo/tenant.ts';

export type Tab = 'floor' | 'team' | 'concierge' | 'stock' | 'owner';
export interface Stage { title: string; status: string; tab: Tab | null; clips: [string, string]; cues: number[] } // cues: ms of each on-screen action

export function buildStages(name: string, catalog: Catalog): Stage[] {
  const n = catalog.branches.length;
  const centres = n === 1 ? 'your centre' : `all ${n} centres`;
  const first = catalog.menus.standard[0];
  const price = `${first.options[0].price.toLocaleString('en-IN')} rupees`;
  return [
    { title: 'Multi-Centre Operations & Room Grid', status: 'Live', tab: 'floor', cues: [2500, 9000], clips: [
      `This is the floor at ${name}. Each room shows who is in session, with the time remaining, and a fifteen minute cleaning gap held after every booking.`,
      `Watch a ${first.name} at ${price} being placed. The room and the therapist are reserved together, across ${centres}.`] },
    { title: 'Therapist Attendance & Shift Control', status: 'Live roster · self check-in preview', tab: 'team', cues: [3000, 8000], clips: [
      'Your register lives here. Arrivals and shift ends are logged against each therapist, so you can see at a glance who is on the floor and who is free.',
      'Only therapists who are on shift are offered for new bookings. Self check-in from their own phones is a preview of what comes next.'] },
    { title: 'AI WhatsApp Concierge & Live Rescheduling', status: 'Active Rollout', tab: 'concierge', cues: [2000, 5000, 8000], clips: [
      `Now a guest of ${name} messages on WhatsApp, asking to move from four o'clock to six. The concierge checks rooms and therapists before it answers.`,
      'And there it is. The appointment has moved on your schedule. This concierge is being rolled out now.'] },
    { title: 'Inventory, Linen & Laundry', status: 'Roadmap Preview', tab: 'stock', cues: [3000, 7000, 11000], clips: [
      'This next part is a preview from our roadmap. When a session finishes, its oils and kits are deducted, and its linen joins the soiled pile.',
      'The batch goes to wash, then returns as ready. You would know what each centre has on the shelf without counting it.'] },
    { title: 'Owner Intelligence, Payroll & CA Sync', status: 'Dashboards live · payroll & CA sync on roadmap', tab: 'owner', cues: [4000, 9000, 14000], clips: [
      `Here is your day in rupees. The simple view answers how ${name} is doing, and the Pro view compares ${centres}, with peak hours and guests worth calling back.`,
      'Therapist payroll and a GST file for your chartered accountant are shown as a roadmap preview, worked from the same bookings.'] },
    { title: 'Your Console, Hands On', status: 'Sandbox', tab: null, cues: [], clips: [
      `That concludes the tour. The console for ${name} is now yours to try.`,
      'Book or move a session, send a WhatsApp message, check a therapist out, or ask for a live set-up call. Nothing here touches real data.'] },
  ];
}

const words = (s: string) => s.split(/\s+/).length;
export const GAP_MS = 2000;
/** reading time when the voice is muted */
export const readingMs = (s: Stage) => Math.min(15000, Math.max(12000, Math.round(words(s.clips.join(' ')) / 3.5) * 1000));
/** safety net if a browser never reports that a clip ended */
export const clipLimitMs = (text: string) => words(text) * 600 + 8000;

export function estimateSeconds(stages: Stage[]): number {
  return Math.round(stages.reduce((n, s) =>
    n + Math.max(words(s.clips.join(' ')) / 2.4 + 1, Math.max(0, ...s.cues) / 1000) + GAP_MS / 1000, 0));
}

export function spokenDuration(seconds: number): string {
  const halves = Math.floor(seconds / 30), over = seconds - halves * 30;
  const count = ['half a minute', 'one minute', 'one and a half minutes', 'two minutes', 'two and a half minutes', 'three minutes', 'three and a half minutes', 'four minutes'];
  const base = count[Math.min(count.length, Math.max(1, over > 20 ? halves + 1 : halves)) - 1];
  return `${over > 20 ? 'just under' : over <= 3 ? 'about' : 'just over'} ${base}`;
}

export const introLine = (seconds: number) =>
  `Welcome to Cognitive Systems. This tailored walkthrough of your operations console will take ${spokenDuration(seconds)}. Sit back while I guide you through, or use the controls below at any time.`;
