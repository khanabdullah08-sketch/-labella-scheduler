/* Jarvis's neural voice. The ElevenLabs key stays here, on the server.
   POST { "text": "..." } -> audio/mpeg. Any error makes the site fall back to the browser's own voice. */
const GEORGE = 'JBFqnCBsd6RMkjVDRZzb';
const MAX_CHARS = 400; // longest Jarvis line; every character costs credits

const fail = (status, error) => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export default async function jarvisSpeak(request) {
  if (request.method !== 'POST') return fail(405, 'POST only');

  // browsers send Origin on every POST, so other websites cannot borrow this voice
  let origin = '';
  try { origin = new URL(request.headers.get('origin')).host; } catch { /* missing or invalid */ }
  if (origin !== new URL(request.url).host) return fail(403, 'Wrong origin');

  let text;
  try { text = (await request.json()).text; } catch { return fail(400, 'Invalid JSON'); }
  text = typeof text === 'string' ? text.trim() : '';
  if (!text || text.length > MAX_CHARS) return fail(400, `text must be 1-${MAX_CHARS} characters`);

  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return fail(503, 'Voice is not configured');
  const voiceId = process.env.ELEVENLABS_VOICE_ID || GEORGE;

  let upstream;
  try {
    upstream = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({
        text,
        model_id: 'eleven_turbo_v2_5',
        voice_settings: { stability: 0.7, similarity_boost: 0.75, style: 0.15, use_speaker_boost: true },
      }),
      signal: AbortSignal.timeout(8000),
    });
  } catch { return fail(502, 'Voice service unreachable'); }
  if (!upstream.ok) {
    console.error('ElevenLabs returned', upstream.status); // visible in Netlify function logs only
    return fail(502, 'Voice service error');
  }
  return new Response(upstream.body, { headers: { 'content-type': 'audio/mpeg', 'cache-control': 'private, no-store' } });
}

// Netlify applies a code-based rate limit only to a function that declares its path.
export const config = {
  path: '/api/jarvis-speak',
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
