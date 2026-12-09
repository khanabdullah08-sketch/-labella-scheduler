/* Pure module: the six stages' narration, timing and auto-advance rules, adapted to the business type.
   Keep every clip under 350 characters: /api/jarvis-speak rejects anything over 400. */
import { VOCAB, type Catalog, type Vertical } from '../demo/tenant.ts';

export type Tab = 'floor' | 'ops' | 'team' | 'concierge' | 'stock' | 'owner';
export interface Stage { title: string; status: string; tab: Tab | null; clips: [string, string]; cues: number[] } // cues: ms of each on-screen action

/** The label on the biometric stage. Change it here if the integration's real status changes. */
export const BIOMETRIC_BADGE = 'Hardware-ready preview';

export function buildStages(name: string, catalog: Catalog, vertical: Vertical = 'spa'): Stage[] {
  const n = catalog.branches.length;
  const v = VOCAB[vertical];
  const centres = n === 1 ? `your ${v.centre}` : `all ${n} ${v.centres}`;
  const unit = v.unit.toLowerCase();

  const stage2: Record<Vertical, Stage> = {
    spa: { title: 'Rooms, Therapists & Cleaning Gaps', status: 'Live', tab: 'floor', cues: [2500, 9000], clips: [
      'Here is the floor. Each room shows who is in session and the minutes remaining. When a session ends, the room is held for a fifteen minute cleaning gap.',
      'Rooms and therapists are checked together, so a time is offered only when both are free. Watch the next guest slot in after the gap.'] },
    salon: { title: 'Chair Queue & Add-on Upsell', status: 'Queue & add-ons preview', tab: 'ops', cues: [3000, 10000], clips: [
      'Here is the chair queue. Appointments and walk-ins share one list, so the front desk sees who is next, which chair, and which stylist.',
      'A walk-in is added now. Then, with the guest seated, the stylist adds a bond repair treatment, and the bill rises with a record of who added it.'] },
    clinic: { title: 'Courses, Laser Lock & Consent', status: 'Packages & consent preview', tab: 'ops', cues: [2000, 8000, 13000], clips: [
      'Clinic courses are tracked per client. This laser course shows its progress, and the laser machine is locked while a doctor is using it.',
      'Digital consent is captured before the procedure. Then the visit is completed, and the course moves to session three of six, next due in twenty eight days.'] },
  };

  return [
    { title: 'Booking Creation & Live Editing', status: 'Live scheduler · audit trail preview', tab: 'floor', cues: [2500, 6500, 11500, 16000, 20000], clips: [
      `A booking arrives for ${name}, first from the website, then from WhatsApp. Both land on one grid, with a ${unit} and a ${v.staff} reserved together.`,
      `Now the front desk edits one live: a new time, a different ${v.staff}, a longer session. Each change is written to an audit trail, with who made it and when.`] },
    stage2[vertical],
    { title: 'Biometric Attendance Sync', status: BIOMETRIC_BADGE, tab: 'team', cues: [3500, 9500], clips: [
      `Attendance syncs from a ZKTeco K40 Pro Plus Wi-Fi device. Each fingerprint punch marks the ${v.staff} present, with the exact time.`,
      `Present staff unlock their slots on the grid. Late arrivals are flagged, and shift hours are worked out automatically. This is a hardware-ready preview.`] },
    { title: 'AI WhatsApp Concierge', status: 'Active Rollout', tab: 'concierge', cues: [2000, 6500, 11500, 15500], clips: [
      `A guest messages ${name} on WhatsApp, asking for the menu and your location. The concierge replies with prices and a map link.`,
      'The guest picks a time. The concierge confirms with branch, name, service, duration and time, and the booking lands on the grid. This is rolling out now.'] },
    { title: 'Owner & GM Controls, Payroll & GST', status: 'Dashboards live · audit log, payroll & CA sync on roadmap', tab: 'owner', cues: [1500, 6500, 11000, 16000, 21000], clips: [
      'Access is role based: Owner, branch manager, and front desk each see only what they need. Every edit and cancellation is logged, to stop revenue leakage. The role split is a preview.',
      `Revenue across ${centres} is shown in rupees, with ${v.staff} payroll and a GST-ready file for your accountant. Payroll and the accountant file are roadmap previews.`] },
    { title: 'Your Console, Hands On', status: 'Sandbox', tab: null, cues: [], clips: [
      `That completes the tour. The console for ${name} is now yours to try.`,
      'Create or move a booking, simulate a fingerprint punch, message the concierge, switch roles, or confirm a live handover call. Nothing here touches real data.'] },
  ];
}

const words = (s: string) => s.split(/\s+/).length;
export const GAP_MS = 2000;
/** reading time when the voice is muted */
export const readingMs = (s: Stage) => Math.min(15000, Math.max(12000, Math.round(words(s.clips.join(' ')) / 3.5) * 1000));
/** safety net if a browser never reports that a clip ended */
export const clipLimitMs = (text: string) => words(text) * 600 + 8000;

export const introLine = (seconds: number) =>
  `Welcome to Cognitive Systems. This tailored walkthrough of your operations console will take ${spokenDuration(seconds)}. Sit back while I guide you through, or use the controls below at any time.`;

/** Whole tour, introduction included. */
export function estimateSeconds(stages: Stage[]): number {
  return Math.round(words(introLine(150)) / 2.4 + 1 + stages.reduce((n, s) =>
    n + Math.max(words(s.clips.join(' ')) / 2.4 + 1, Math.max(0, ...s.cues) / 1000) + GAP_MS / 1000, 0));
}

export function spokenDuration(seconds: number): string {
  const halves = Math.floor(seconds / 30), over = seconds - halves * 30;
  const count = ['half a minute', 'one minute', 'one and a half minutes', 'two minutes', 'two and a half minutes', 'three minutes', 'three and a half minutes', 'four minutes'];
  const base = count[Math.min(count.length, Math.max(1, over > 20 ? halves + 1 : halves)) - 1];
  return `${over > 20 ? 'just under' : over <= 3 ? 'about' : 'just over'} ${base}`;
}
