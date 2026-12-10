import { getStore } from '@netlify/blobs';
export const openStore = () => getStore({ name: 'biometric-receiver', consistency: 'strong' });
// Only these variables are read: admin / read-only tokens, monitor switch, alert channels (Telegram bot token + optional
// chat id, optional webhook, optional dead-man ping URL) and the public anon keys of the target databases (names ending
// in _ANON_KEY, e.g. DEMO_SUPABASE_ANON_KEY). Never a service-role key or any scheduler variable.
const NAMES = ['RECEIVER_ADMIN_TOKEN', 'RECEIVER_READONLY_TOKEN', 'MONITOR_ENABLED', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'ALERT_WEBHOOK_URL', 'HEALTHCHECK_PING_URL'];
export const env = () => {
  const out = Object.fromEntries(NAMES.map(k => [k, process.env[k] || '']));
  for (const [k, v] of Object.entries(process.env)) if (/^[A-Z][A-Z0-9_]{1,40}_ANON_KEY$/.test(k)) out[k] = v || '';
  return out;
};
