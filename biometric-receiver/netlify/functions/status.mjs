import { handleStatus } from '../../lib/core.mjs';
import { openStore, env } from '../../lib/netlify-store.mjs';
export default (req, context) => handleStatus(req, context, openStore(), env());
export const config = { path: ['/status'], rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
