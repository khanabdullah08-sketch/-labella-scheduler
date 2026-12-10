// One-time branch network confirmation page (/confirm-network/<token>). The token is a capability; GET only shows the
// page (safe for link previews), POST records the phone's public address and compares it with the refused machine address.
import { handleConfirm } from '../../lib/core.mjs';
import { openStore, env } from '../../lib/netlify-store.mjs';
export default (req, context) => handleConfirm(req, context, openStore(), env());
export const config = { path: ['/confirm-network/*'], rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
