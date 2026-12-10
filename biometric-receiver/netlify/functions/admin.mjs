import { handleAdmin } from '../../lib/core.mjs';
import { openStore, env } from '../../lib/netlify-store.mjs';
export default (req, context) => handleAdmin(req, context, openStore(), env());
export const config = { path: ['/admin/devices', '/admin/devices/*', '/admin/fleet', '/admin/telegram/*'], rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
