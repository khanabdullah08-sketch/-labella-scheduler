/* Pure module: the ten chapters of the presentation, their timing and the auto-advance rules.
   Narration text lives in narrationManifest.ts (fixed lines, recorded once as .mp3); this file only says which clips
   play in which chapter and when the on-screen actions happen. */
import type { Vertical } from '../demo/tenant.ts';
import { BY_ID, type Clip } from './narrationManifest.ts';

export type Tab = 'team' | 'booking' | 'concierge' | 'floor' | 'audit' | 'ops' | 'stock' | 'roles' | 'intel' | 'handover';
export interface Chapter {
  n: number; title: string; status: string; tab: Tab;
  clock: number; // the sample day's time, in minutes, when the chapter opens
  clips: [Clip, Clip];
  cues: number[]; // ms from the chapter's start for each on-screen action
}

/** The label on the biometric chapter. Change it here if the integration's real status changes. */
export const BIOMETRIC_BADGE = 'Hardware-ready preview';

const need = (id: string) => { const c = BY_ID[id]; if (!c) throw new Error(`No narration clip "${id}"`); return c; };
const pair = (key: string): [Clip, Clip] => [need(`${key}-a`), need(`${key}-b`)];

const CH6: Record<Vertical, { title: string; status: string }> = {
  clinic: { title: 'Clinic Courses, Laser Lock & Consent', status: 'Courses, laser lock & consent: preview' },
  salon: { title: 'Chair Queue, Add-ons & Retail Commission', status: 'Queue, add-ons & commission: preview' },
  spa: { title: 'Couple Suites, Prep Buffers & Memberships', status: 'Suites, prep & memberships: preview' },
};

const MIN = 60;
export function buildChapters(vertical: Vertical = 'spa'): Chapter[] {
  const c = (n: number, title: string, status: string, tab: Tab, clock: number, key: string, cues: number[]): Chapter =>
    ({ n, title, status, tab, clock, clips: pair(key), cues });
  return [
    c(1, 'Morning Opening & Biometric Roster', BIOMETRIC_BADGE, 'team', 9 * MIN + 45, 'ch01', [4000, 9000, 14000, 19000, 28000, 38000]),
    c(2, 'Customer Self-Booking & 7-Minute Slot Lock', 'Live', 'booking', 11 * MIN, 'ch02', [3000, 10000, 18000, 27000, 36000, 44000]),
    c(3, '24/7 AI WhatsApp Concierge', 'Active Rollout', 'concierge', 12 * MIN + 30, 'ch03', [3000, 9000, 18000, 28000, 44000]),
    c(4, 'Live Floor, Timers & 15-Minute Buffers', 'Live floor · buffer set per centre', 'floor', 15 * MIN + 30, 'ch04', [4000, 12000, 21000, 31000, 44000]),
    c(5, 'Mid-Day Rescheduling & Audit Trail', 'Audit trail: preview', 'audit', 15 * MIN + 20, 'ch05', [4000, 13000, 24000, 34000, 44000]),
    { n: 6, ...CH6[vertical], tab: 'ops', clock: 15 * MIN + 20, clips: pair(`ch06-${vertical}`), cues: [4000, 12000, 22000, 32000, 44000] },
    c(7, 'Consumables, Stock & Laundry', 'Roadmap preview', 'stock', 19 * MIN, 'ch07', [4000, 13000, 22000, 32000, 44000]),
    c(8, 'Role-Based Control', 'Role split: preview', 'roles', 15 * MIN + 20, 'ch08', [4000, 12000, 22000, 32000, 44000]),
    c(9, 'Revenue Intelligence, Payroll & CA Sync', 'Dashboards live · payroll & CA sync on roadmap', 'intel', 20 * MIN + 30, 'ch09', [3000, 11000, 20000, 30000, 44000]),
    c(10, '48-Hour Onboarding & Handover', 'Your set-up', 'handover', 20 * MIN + 30, 'ch10', [5000, 13000, 21000, 30000]),
  ];
}

const words = (s: string) => s.split(/\s+/).length;
export const GAP_MS = 2000;     // pause before the next chapter
export const BREATH_MS = 2000;  // pause between a chapter's two clips
/** reading time when the voice is muted */
export const readingMs = (ch: Chapter) => Math.min(24000, Math.max(16000, Math.round(words(ch.clips.map(x => x.text).join(' ')) / 3) * 1000));
/** safety net if a browser never reports that a clip ended */
export const clipLimitMs = (text: string) => words(text) * 600 + 8000;

/** Seconds one chapter takes: its speech or its last on-screen action, whichever is longer, plus the pause. */
export const chapterSeconds = (ch: Chapter) =>
  Math.max(ch.clips.reduce((n, x) => n + x.estimatedSec, 0) + BREATH_MS / 1000, Math.max(0, ...ch.cues) / 1000) + GAP_MS / 1000;

/** Whole presentation, opening announcement included. */
export const estimateSeconds = (chapters: Chapter[]) => Math.round(need('welcome').estimatedSec + 1 + chapters.reduce((n, ch) => n + chapterSeconds(ch), 0));
/** Time left from the start of chapter index `from`. */
export const remainingSeconds = (chapters: Chapter[], from: number) => Math.round(chapters.slice(from).reduce((n, ch) => n + chapterSeconds(ch), 0));

export const minutesText = (seconds: number) => {
  const m = Math.max(1, Math.round(seconds / 60));
  return `about ${m} ${m === 1 ? 'minute' : 'minutes'}`;
};
