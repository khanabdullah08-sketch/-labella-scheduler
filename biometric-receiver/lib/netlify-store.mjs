import { getStore } from '@netlify/blobs';
export const openStore = () => getStore({ name: 'biometric-receiver', consistency: 'strong' });
// Only these variables are read: the admin token, the optional alert webhook, and the public anon keys of the
// branch databases (names ending in _ANON_KEY, e.g. DEMO_SUPABASE_ANON_KEY). Never a service-role key.
export const env = () => {
  const out = { RECEIVER_ADMIN_TOKEN: process.env.RECEIVER_ADMIN_TOKEN || '', ALERT_WEBHOOK_URL: process.env.ALERT_WEBHOOK_URL || '' };
  for (const [k, v] of Object.entries(process.env)) if (/^[A-Z][A-Z0-9_]{1,40}_ANON_KEY$/.test(k)) out[k] = v || '';
  return out;
};
