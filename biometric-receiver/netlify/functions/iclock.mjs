import { handleIclock } from '../../lib/core.mjs';
import { openStore, env } from '../../lib/netlify-store.mjs';
export default (req, context) => handleIclock(req, context, openStore(), env());
export const config = {
  path: ['/iclock/*'],
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ['ip', 'domain'] }
};
