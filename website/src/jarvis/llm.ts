/* Optional live model. Set VITE_JARVIS_ENDPOINT to your own server; it receives { text, profile }
   and returns { reply, patch?, section?, view? }. Anything wrong falls back to the local parser. */
import { parseCommand, type Result } from './parser.ts';
import type { Profile } from '../demo/tenant.ts';

const ENDPOINT = import.meta.env.VITE_JARVIS_ENDPOINT as string | undefined;
const SECTIONS = ['customise', 'scheduler', 'whatsapp', 'dashboard', 'inventory'];

export async function ask(text: string, profile: Profile): Promise<Result> {
  if (ENDPOINT) {
    try {
      const res = await fetch(ENDPOINT, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, profile }), signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        const r = await res.json();
        if (typeof r?.reply === 'string') return {
          reply: r.reply.slice(0, 400),
          patch: r.patch && typeof r.patch === 'object' ? r.patch : undefined, // sanitised by update()
          section: SECTIONS.includes(r.section) ? r.section : undefined,
          view: r.view === 'pro' || r.view === 'simple' ? r.view : undefined,
        };
      }
    } catch { /* fall back */ }
  }
  return parseCommand(text, profile);
}
