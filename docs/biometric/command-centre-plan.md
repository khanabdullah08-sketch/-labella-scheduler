# Central Biometric Device Management — Command Centre module (plan, ready to build)

Status: architecture inspected (10 Dec 2026); no change made in the Command Centre repository yet.

## What exists
- **Command Centre** (`cognitive-command-centre`, its own repository): Next.js 16 (App Router) + React 19, Prisma on
  Supabase Postgres (`cc_*` tables), deployed on Netlify; cloud mode protected by a password session
  (`src/middleware.ts` → `src/lib/gate.ts`), with a small list of open routes that check their own credentials.
- **Receiver** (`cognitiveadms`): the only place that knows machines, networks and health. Admin API, token in the
  `Authorization` header:
  - `GET /admin/fleet` — every machine: client, branch, state, since, last contact, branch-hours uptime, pending,
    last alert, firmware. **No IPs, MACs, staff or attendance.** Accepts a read-only token.
  - `GET /admin/devices/<SN>/health`, `GET …/daily?date=` — history and the daily reliability record.
  - `PUT /admin/devices/<SN>` (register / reassign / enable / disable), `POST …/commands`,
    `POST …/ip-confirmation` — operator actions, admin token only.

## Design
- The Command Centre never talks to client databases and never stores attendance. It calls the receiver
  **server-side only** (route handlers / server components); tokens live in the Command Centre's Netlify
  environment and never reach the browser.
- Phase 1 (read-only): `RECEIVER_READONLY_TOKEN` in both projects.
  - `src/lib/receiver.ts`: `fetchFleet()`, `fetchDaily(sn, date)` with a 5 s timeout and a clear "receiver
    unreachable" state.
  - `src/app/devices/page.tsx`: fleet table grouped by client → branch (state chip, last contact, uptime %, pending,
    last alert), refresh every 60 s; covered by the existing session gate (not added to `OPEN`).
  - Optional `cc_device_snapshot` table (daily row per machine: uptime, disconnections, deliveries) for long-term
    history — receiver keeps 14 days.
- Phase 2 (operator actions, after phase 1 is in use): server actions calling the receiver with the admin token
  for enable / disable, reassignment, commands (restart only outside branch hours — enforced by the receiver),
  network confirmation links; every action also written to the receiver's audit log.
- Phase 3 (scale): per-client scoping if staff other than the founder get access; receiver per-tenant tokens.

## Steps to build phase 1
1. Owner sets `RECEIVER_READONLY_TOKEN` (≥ 24 random chars) in both Netlify projects; redeploy both.
2. Add `src/lib/receiver.ts`, `src/app/devices/page.tsx`, a nav link, and tests for the fetch / error states.
3. Deploy the Command Centre; check that the page needs a session and shows no network data.
