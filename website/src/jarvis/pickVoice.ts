/* Pure scoring, so it can be tested without a browser. */
const NAMED = [/\bdaniel\b/i, /\barthur\b/i, /google uk english male/i, /microsoft george/i];

type V = { name: string; lang: string };

function score(v: V): number {
  const lang = v.lang.replace('_', '-').toLowerCase();
  if (!lang.startsWith('en')) return 0;
  const quality = /premium|enhanced|natural|neural/i.test(v.name) ? 0.5 : 0;
  if (lang === 'en-gb') {
    const i = NAMED.findIndex(r => r.test(v.name));
    return (i >= 0 ? 100 - i * 10 : 50) + quality;
  }
  return (lang === 'en-au' ? 30 : lang === 'en-us' ? 20 : 10) + quality;
}

export function pickVoice<T extends V>(voices: T[]): T | null {
  let best: T | null = null;
  for (const v of voices) if (score(v) > (best ? score(best) : 0)) best = v;
  return best;
}
