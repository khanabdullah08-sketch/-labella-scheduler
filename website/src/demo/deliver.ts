/* Sends a demo request to the webhook or Supabase. Callers must check CONNECTED and never claim success otherwise. */
const env = import.meta.env;
const WEBHOOK = env.VITE_DEMO_WEBHOOK_URL as string | undefined;
const SUPA = env.VITE_SUPABASE_URL as string | undefined;
const KEY = env.VITE_SUPABASE_ANON_KEY as string | undefined;
export const CONNECTED = !!(WEBHOOK || (SUPA && KEY));

export async function deliver(body: object) {
  const res = WEBHOOK
    ? await fetch(WEBHOOK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), keepalive: true, signal: AbortSignal.timeout(15000) })
    : await fetch(`${SUPA!.replace(/\/$/, '')}/rest/v1/demo_requests`, {
        method: 'POST', headers: { 'content-type': 'application/json', apikey: KEY!, authorization: `Bearer ${KEY}`, prefer: 'return=minimal' },
        body: JSON.stringify(body), keepalive: true, signal: AbortSignal.timeout(15000),
      });
  if (!res.ok) throw new Error(String(res.status));
}

export function saveRequest(body: object, slug: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(body, null, 2)], { type: 'application/json' }));
  a.download = `demo-request-${slug}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
