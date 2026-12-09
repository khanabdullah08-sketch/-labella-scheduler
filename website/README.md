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

## CRM and verticals

- Business types: `/spas`, `/salons`, `/clinics` (landing pages) and `?vertical=spa|salon|clinic` choose the type for the walkthrough. Each has its own menu, words (room/chair/suite, therapist/stylist/practitioner) and narration (`src/tour/script.ts`, `src/verticals.ts`).
- **Set up the CRM once:** run `supabase/cognitive_crm.sql` in Supabase; in the website's Netlify environment set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `CRM_ADMIN_PIN` (8+ characters), optionally `CRM_ALERT_WEBHOOK_URL`; redeploy. All four are server-only: never give them a `VITE_` prefix (the build refuses `VITE_CRM_ADMIN_PIN` and a service_role key).
- `/api/crm-lead` creates the lead when a visitor launches the demo and records stages viewed, sandbox use and call requests. Without the Supabase variables it answers 503 and the site falls back to `VITE_DEMO_WEBHOOK_URL` or `VITE_SUPABASE_*`.
- `/crm` is the founder pipeline (noindex, not in the sitemap). The PIN is checked by `/api/crm-admin` on the server. To read leads with Supabase Auth instead, add yourself to `crm_admins` (see the SQL).
- Demo-only previews, not in the real console in `../src`: audit trail, role split, biometric punches (`BIOMETRIC_BADGE` in `src/tour/script.ts` is the label), chair queue and add-ons, course tracker, laser lock, consent, batch/expiry, laundry, payroll and the CA file.

## Jarvis voice: record once, play free forever

The 10-step presentation (about 6 minutes, paced by the recorded length of each clip in `src/tour/durations.json`) is fixed text, listed in `src/tour/narrationManifest.ts` (26 clips, each under 350 characters; nothing a visitor types is ever read aloud: their business name is shown on screen only).

1. Put `ELEVENLABS_API_KEY` (and optionally `ELEVENLABS_VOICE_ID`, default George) in your shell or in `website/.env`.
2. Run `npm run generate-audio`. It records every clip that has no file yet into `public/audio/<id>.mp3` (model `eleven_turbo_v2_5`, stability 0.70, similarity 0.75, style 0.15), and prints the characters used. `npm run generate-audio -- --force` records everything again. If a clip fails, run it again: it records only what is missing.
3. `git add public/audio` and commit. The site plays those files: no API key on the server and no monthly cost.

The player tries `/audio/<id>.mp3` first. Only if that file is missing does it ask `/api/jarvis-speak` (if you deployed that function with a key), and then the browser's British voice. So the site works before you record anything.

## Jarvis voice (live function, optional)

The site asks `/api/jarvis-speak` for audio and caches each line for the session. Without it (plain `npm run dev`,
no key, or an ElevenLabs error) the browser's British voice is used. To try it locally, run `netlify dev` in `website/`.
The endpoint accepts 400 characters at most, only from the site itself, 20 calls a minute per visitor. The origin check
does not stop a determined script, so also set a credit limit on the key in ElevenLabs.

## Deploy

A new Netlify site from this repo with **Base directory = website**.

## Environment variables (all optional, see .env.example)

| Variable | Purpose |
| --- | --- |
| `VITE_SITE_URL` | canonical, Open Graph and sitemap address. Optional on Netlify, which supplies its primary domain as `URL`; with neither, those tags and `sitemap.xml` are left out rather than pointing at localhost |
| `VITE_CONTACT_EMAIL` | public contact address (default `hello@cognitivesystemsplatform.com`). Vite only exposes `VITE_` variables, so `NEXT_PUBLIC_CONTACT_EMAIL` has no effect here |
| `VITE_CONTACT_PHONE` | public phone and WhatsApp number (default `+91 880 078 8828`); the call and `wa.me` links follow it |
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
