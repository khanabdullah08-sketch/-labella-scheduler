# Cognitive Systems website

Marketing site and Jarvis live demo (React + TypeScript + Vite). It is separate from the client scheduler:
the root build, `netlify.toml` and `tenants/` are not changed by it.

`/` is the Jarvis walkthrough (`src/pages/Walkthrough.tsx`); `/explore` is the scrolling page with the editable previews.

The walkthrough asks for contact details, sends the lead **on launch** (only if `VITE_DEMO_WEBHOOK_URL` or Supabase is set; otherwise leads are lost), plays six auto-advancing stages (script and timing: `src/tour/script.ts`) and ends in a sandbox. In the demo, laundry/stock, payroll, the CA file, self check-in and the WhatsApp agent are previews: the real console in `../src` does not have them. The demo tenant uses a 15-minute cleaning gap; check `rules.bufferMins` before going live with an imported one.

## Run (Node 22.6+)

    cd website
    npm install
    npm run dev        # http://localhost:5173
    npm run build      # type-check + static pages in dist/
    npm run preview    # serve dist/
    npm test           # parser, slot rules, export -> real scheduler build

## Jarvis voice

The site asks `/api/jarvis-speak` for audio and caches each line for the session. Without it (plain `npm run dev`,
no key, or an ElevenLabs error) the browser's British voice is used. To try it locally, run `netlify dev` in `website/`.
The endpoint accepts 400 characters at most, only from the site itself, 20 calls a minute per visitor. The origin check
does not stop a determined script, so also set a credit limit on the key in ElevenLabs.

## Deploy

A new Netlify site from this repo with **Base directory = website**.

## Environment variables (all optional, see .env.example)

| Variable | Purpose |
| --- | --- |
| `VITE_SITE_URL` | canonical, Open Graph and sitemap address |
| `VITE_DEMO_WEBHOOK_URL` | demo requests are POSTed here as JSON |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | alternative: insert into `demo_requests` (run `demo_requests.sql`) |
| `VITE_JARVIS_ENDPOINT` | your own server for a live model (contract in `src/jarvis/llm.ts`) |
| `VITE_JARVIS_VOICE_ENDPOINT` | optional: replaces `/api/jarvis-speak` with another voice server |
| `ELEVENLABS_API_KEY` | **server only**, for `netlify/functions/jarvis-speak.js`; set in Netlify, then redeploy |
| `ELEVENLABS_VOICE_ID` | server only, optional; defaults to George (`JBFqnCBsd6RMkjVDRZzb`) |

With neither delivery option set, the form says the request was not sent.

## Visitor demo -> live client

1. Get the configuration: either the submitted request (it carries `demo_config`), or open the site with
   `?founder` and click **Export Tenant Config** (downloads `tenant.json` and `catalog.json`; put both in one folder).
2. From `website/`: `npm run import-demo -- <request.json or folder> [slug]` creates `tenants/<slug>/`.
3. Replace the placeholder `favicon.ico`, branch phones (`910000000000`) and addresses; check prices and GST.
4. From the repo root: `node scripts/gen-seed.mjs <slug>`, run the SQL in Supabase, then create the client's
   Netlify site with `TENANT`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`.

Therapist counts are per branch in the demo; the scheduler has one `rules.therapistMax`, set to the largest.
Founder mode only hides a button. It exports nothing but the visitor's own entries.
