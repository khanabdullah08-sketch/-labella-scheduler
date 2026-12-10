// Scheduled device health check, every 5 minutes (about 8,640 runs a month). Not reachable by URL.
// Does nothing until MONITOR_ENABLED=1 is set in the receiver's Netlify environment (no deploy needed to switch it).
import { runMonitor } from '../../lib/core.mjs';
import { openStore, env } from '../../lib/netlify-store.mjs';
export default async () => {
  if (process.env.MONITOR_ENABLED !== '1') return;
  const s = await runMonitor(openStore(), env()); console.log('[monitor] ' + JSON.stringify(s));
};
export const config = { schedule: '*/5 * * * *' };
