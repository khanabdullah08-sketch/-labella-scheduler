# Wellness Platform Handoff

## 0. GUARDRAILS, BRANCHES & UI REDESIGN (`demo` branch)

**Machine guardrails (8 GB Intel MacBook Air):** NEVER run `npm test` / `vitest` / `jest` / PGlite suites; never touch or scan `node_modules/` or `test/`; no recursive `grep`/`find` across the workspace. Allowed checks only: `node --check src/js/<file>.js`, `TENANT=thalasso node scripts/build.mjs`, `TENANT=labella node scripts/build.mjs` (needs `SUPABASE_URL` + `SUPABASE_ANON_KEY` in the env, as on Netlify), `ELECTRON_RUN_AS_NODE=1 "/Applications/Visual Studio Code.app/Contents/MacOS/Code" scripts/verify-today.mjs` (node is not on PATH — use VS Code's bundled Node the same way for `--check`/build), and `git --no-pager …`.

**Session guardrails (still in force):** no production changes, no production database writes, no merge or deploy to `main`, no DNS / SSL changes, no paid services and no public exposure of port 4370 without approval; no third-party biometric cloud; never weaken HTTPS. Never commit the untracked `supabase/seed_demo.sql`, `.claude/launch.json` or `website/`. Git has no identity configured: commit with `git -c user.name="Abdullah Khan" -c user.email="ab@Abdullahs-MacBook-Air.local" commit …` (do not change git config); end commit messages with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. `biometric-receiver` is both a branch and a folder: use `refs/heads/biometric-receiver --` in git commands. Receiver commits are made on `demo` and cherry-picked (`-x`) to `biometric-receiver`, whose push deploys cognitiveadms. The assistant never types passwords, API keys or tokens into dashboards — the user enters them.

**Branches:** `main` = production (Netlify auto-deploys the live client sites) — **keep untouched during the UI redesign**. `demo` = staging / Netlify Deploy Preview for the single-screen "Operations Command Center". Repo: `khanabdullah08-sketch/-labella-scheduler`.

**Notes-tag conventions (must stay backward compatible):** `[[PAID:<amt>:<mode>]]` partial payment, `[[SP:<m1>:<a1>:<m2>:<a2>]]` split payment, `[[GRP:<groupId>:PRIMARY|CHILD]]` group booking (survives billing rewrites: `stripAllMeta` strips only SP / PAID), plus the add-on / discount / 2nd-therapist / source metadata handled by the existing parsers in `billing.js` / `booking-form.js` / `room-view.js`. Zero-buffer rule: `■ End` frees the room and both therapists immediately, with no confirmation popup.

**Operations Command Center (built on `demo`, target: 27" display, no page scrolling for daily ops):**
- **Palette "Warm Sand & Sage"** — scoped to `#dvModal` in `src/index.template.html` (guest booking page keeps the tenant brand): canvas `#F5F3EE`, panels `#FCFBF8` + borders `#E2DDD5`, text `#2C2A29`, primary actions / ribbon `#3B6E5C`.
- **Top header bar** — left: `[Day View] [Admin]` (owner/manager only; button id `dvTabPrices`, `dvTab('prices')` — renamed from "Menu"), Branch, Date, Refresh, + Therapist, CSV, Print, Log out, Close; far right: `#dvKpi` chips (Bookings · Net Revenue · Discounts · Payment Modes · GST (LaBella) · In session). Payment Modes = rupees per mode from `paymentModeSummary()` / `paymentModeTotals()` (utils.js): full payments → `payment_method`; `[[SP]]` → each split amount; `[[PAID]]` → paid amount to its mode (`split` mode spread over the SP modes) and, once no longer pending, the balance to `payment_method`; pending / cancelled excluded. The per-mode sum equals Net Revenue. Hidden on the Menu tab (`mpShow`).
- **Therapist capsule strip** (`thRenderGrid` → `thCapsules`, roster.js) above the Room View, wraps to fit ~30: GREEN `#DCFCE7/#16A34A/#14532D` arrived & free "Name (X)" (by arrival ASC) → PINK `#FEE2E2/#DC2626/#7F1D1D` busy "Name (X) · HH:MM" (free-at, back-to-back sessions chained, `actual_end_min` honoured; by free-at ASC) → GREY `#E5E7EB/#9CA3AF/#374151` not arrived / on leave / shift ended (last). X = the day's non-cancelled sessions (1st or 2nd therapist). Clicking opens `thPopover` (fixed z-9999 popover, shares `dvMountFloat`/`dvCloseRoomPicker`): arrival time + Save / "Now", `■ End shift now` (one click → `end_shift(p_force:true)`), Reopen, Leave, remove (armed by a 2nd click). No `confirm()`/`alert()` in these paths — results go to `dvToast()`.
- **Docked booking panel** (`#dvAddDock`): `#dvAdd` (440px, compact rows: banner · Booking Type · Name/Phone/ID · Therapy/Time/ends pill · Therapist/2nd/requested · Payment/Split/GST preview · Add-on + Discount · Notes + Additional notes · membership & client-history cards · + Add Booking) with the vertical `BOOKING RIBBON` tab (`#dvRibbon`, `dvShowAdd()`); collapsed → Room View full width. Open/closed state remembered in `localStorage.dvAddOpen` (default open, applied in `dvGate`). All element ids unchanged, so booking-form.js is untouched.
- **Room View** (`dvGrid`): own scroll area `#dvGridScroll` (`max-height: calc(100vh - 200px)`; opens at the NOW line once per date/branch), sticky room header (z-5) and sticky-left Time column (z-4). Card colours: paid → `dvProgressBg(pct)` sharp gradient `#DCFCE7` (elapsed, above NOW) / `#FEE2E2` (remaining) at `pct = clamp((now − start)/duration·100, 0, 100)` (`dvProgressPct`; future = pink, past/ended = sage); pending → `#FEF3C7` + PENDING badge; unassigned → dashed amber border. `dvLoad()` keeps the current grid and its scroll position when reloading the same date + branch (it only shows "Loading…" when the day/branch changes).
- **Room View cards (commit `c588d31`)** — 3 larger lines sized for a 27" screen (CSS in `index.template.html`):
  - `.dv-cl1` 13.5px bold: `Time · Guest · XXm` (first name; click it → `dvGuestNameEdit` → `persistGuestName` rpc). `.dv-cl2` 12.5px medium: full therapy name. `.dv-cl3` 12px semibold: `Therapist 1 & Therapist 2` (or one name / "No therapist").
  - Lines show by card height (2px/min): line 2 ≥ 42px, line 3 ≥ 58px, action row ≥ 84px. A 30-min card shows the 3 lines but no buttons — clicking any room card (`dvCardClick`) opens the Edit drawer, which also holds Billing / End Therapy / No-Show / Cancel. Unassigned cards: single click → floating room picker, double click → Edit drawer.
  - Action row = ONLY `Edit` · `Billing` · `End Therapy` · `No-Show` via `dvCardAction(id, 'edit'|'billing'|'end'|'noshow'|'cancel'|'room')`. The room badge, `+2nd`, the `⋯` menu (`dvCardMenu`) were removed.
  - `End Therapy` = `dvEndTherapy` (see below): no popup, card turns full sage at once, room + both therapists released with 0 buffer. An ended card shows `Ended ✓` instead.
  - `No-Show` and `Cancel` use `dvArmThen(btn, label, fn)`: 1st click arms the button red ("Confirm No-Show?" / "Confirm Cancel?") for 4 s, 2nd click runs `dvMark` (status-only update, allowed by RLS). No `window.confirm()` anywhere in these paths.
- **Inline drawers** (`dvDrawerOpen` / `dvDrawerClose`, room-view.js): ONE drawer at a time, mounted inside the card's column directly under the card (`position:absolute`, z-9, ≥480px wide, shifted left if it would overflow the Room View), so it scrolls with the timeline. `dvGrid()` closes it on every re-render. The bottom ledger is never opened.
  - **Edit Session drawer** (`dvEditOpen` → `dvEditSave`): Therapy (`es-srv-{id}`), Start time (`es-time`), Duration (`es-dur`, value `dur|price|service_option_uuid`; live "Ends HH:MM (0-min buffer)" preview via `dvEditPreview`; owner/manager (`dvCanCustom()`) get "Custom minutes / amount…"), Room (`es-room`, Unassigned + Room 1..N with busy hints), Therapist 1 (`es-th1`, roster select, busy / not-arrived disabled), Therapist 2 (`es-th2` type-to-search `<input list>` + datalist, resolved by `resolveTherapistByName`; blank = none), `Save Changes`, `Close`. The therapy list with option UUIDs comes from `branches.menu_id` → `services`/`service_options` (`dvEditMenu`); if that fails it falls back to the page menu (duration change only).
  - Save order: therapy or start-time change → `dvApplyReschedule` (`reschedule_booking`), else duration-only → `dvApplyDuration` (`adjust_session`); both keep the upgrade-balance logic (`applyUpgradeBalanceMeta` + `persistUpgradeBalance` → `[[PAID]]` + pending). Then `assign_room`, then `assign_therapist` primary / secondary (clears slot 2 first when moving the 2nd therapist into slot 1). Errors appear in `#es-msg-{id}` inside the drawer; if an earlier step already saved, a toast is shown and the day reloads. Success → toast + `dvLoad()` (bookings → `thLoad()` roster → KPIs, cards, ledger).
  - `thCandidates(loc, date, start, dur, excludeId)` skips the booking being edited, so its own slot never makes its therapists look busy.
  - **Billing drawer** (`dvBillingToggle(id)` → `blPanelHtml(b)`, billing.js): payment mode, split payment (`[[SP:m1:a1:m2:a2]]` in notes), add-on and discount, membership / gift-certificate lookup, GST preview on the new non-cash portion, partial-payment banner (`[[PAID]]`). `dvBillingSave` → `update_booking_billing` + `update_booking_notes`, then closes the drawer and reloads. Note: add-ons and discounts are stored in the `addon_text/addon_amt` and `discount_text/discount_amt` columns, not as `[[ADDON:...]]` / `[[DISC:...]]` notes tags (those tags are not used by the current code).
- **■ End** (`dvEndTherapy`): no confirm; sets `actual_end_min`/`ended_early_at` locally, re-renders grid + capsules + KPI at once (card full sage, room + therapists free), then `end_therapy` rpc → `dvLoad()`; on refusal it rolls back and shows a toast. Zero buffer everywhere on the client: room picker clash, `thStatus`/`thFreeAt`, `thCandidates` all use `actual_end_min || end_min` (and `thCandidates` now also sees bookings that only have a 2nd therapist).
- **Bottom ledger** (`dvList`): hidden by default behind `Show Table View` (`dvTableShow()`). Strictly read-only — no `<input>`, `<select>`, `<textarea>` or `<button>` — with exactly 8 columns: `Time` · `Guest Name` · `Number` · `Therapy` · `Room` · `Therapist` · `Payment` (paid amount / "₹X Pending" / partial "Paid ₹A + ₹B Pending") · `Payment Mode` (Cash / UPI / Card / Membership / Pending / "Split" + breakdown). Clicking a row → `dvJumpToBooking(id)` scrolls the Room View to that card and flashes it. Removed for good: the table's inline editors (`dvRoomSelect`, `dvDurToggle`/`dvDurSave`, `dvRescheduleToggle`/`dvRescheduleSave`, `dvMoreToggle`, `bk-panels-{id}` rows) and the popup therapist pickers (`dvAssign` prompt, `dvAssign2` panel).
- verify-today (Areas 3–7 and 11 updated for the drawers and the read-only ledger) → **210 PASS, 0 FAIL** at commit `c588d31`.

**Memberships, revenue rules and group booking (after `c588d31`):**
- **Admin tab** — the top-left "Menu" button is now labelled **Admin** (same id / handler). Owner/manager + v2 only (`MP.canEdit`). Layout and contents: see "Admin sub-tabs" below. Selling / renewing a membership is also available to front-desk staff on the Day View (see "+ Membership" below); the Excel / CSV upload stays Admin-only.
- **DB migration `supabase/migrations/20261205000100_membership_sales_and_import.sql` (must be run in Supabase before use)** — adds `memberships.purchase_date` (back-filled) + `purchase_type` (new|renewed), table `membership_sales` (one row per purchase with Amount > 0: branch, sale_date, amount, payment_mode cash/upi/card; staff read-only via RLS), rpc `save_membership_purchase(...)` (New inserts; Renewed updates the same M-No and adds the amount; Amount 0 → mode `legacy`, no sale row; statuses ok / forbidden / code_exists / invalid_*), and rpc `import_memberships(p_branch_id, p_rows jsonb)` (manager-only, ≤2000 rows, upsert by code inside that branch, GC- prefix = gift certificate, sale row for Amount > 0 de-duplicated, returns inserted/updated/sales/errors). If the rpcs are missing the UI says to run this migration.
- **Membership form** (`mbrSave` → shared `mbrSubmit(ids, branchCode, btn)`, also used by the Day View drawer): Branch (locks redemption to that branch — look-ups already filter by `branch_id`), Type New/Renewed, Kind, M-No (blank = next), Guest Name, Contact (10-digit or NA), Amount, Payment Mode Cash/UPI/Card, Total + Remaining Sessions, Purchase + Expiry Date, Notes. Messages show inline in `#mbrFormMsg`.
- **Excel / CSV upload** (zero dependencies): required Branch dropdown (`#mbrImpBranch`), payment mode for paid rows (`#mbrImpMode`), `Download Sample Template (.csv)` (`mbrTemplateCsv`, the 9 columns `Name, Contact, M-No, Amount, Sessions, SessionsRemaining, Purchase Date, ExpiryDate, New or Renewed`), file picker `.xlsx/.xls/.csv` (`mbrImpFileChosen`: CSV via `mbrParseCsv`; .xlsx via a built-in ZIP reader `mbrUnzip` + `DecompressionStream('deflate-raw')` + regex XML (`mbrParseXlsx`; first sheet, shared/inline strings, Excel serial dates); old binary .xls → "Save As .xlsx or CSV"). Headers are matched case-insensitively incl. aliases (`MBR_HEADER_MAP`); dates YYYY-MM-DD, DD/MM/YYYY, "5 Dec 2026" or Excel serials; Amount blank/0 → 0 (no revenue); M-No `7`/`M7` → `M-7`. Live preview (`mbrPreviewRender`) badges each row OK / error (duplicate M-No in file, missing name / M-No / sessions, bad numbers or dates, remaining > total) / warning (today's revenue, odd contact). `Confirm & Import X Members` (`mbrImportConfirm`) sends only valid rows, 500 per rpc call.
- **Revenue rules** (utils.js `paymentModeTotals`, room-view.js `dvKpi`): membership / GC **redemptions are never revenue** — any `membership` amount (full, split part, PAID part) is dropped, only the out-of-pocket cash/UPI/card split portion counts (record an add-on on a redemption as a split, otherwise it is not counted). **Membership sales** (`membership_sales` rows of the day + branch, loaded by `dvLoadMbrSales()` before `await thLoad();` in `dvLoad`, v2 only) are added to Net Revenue and the Cash/UPI/Card chip (`mergeModeTotals`), and get their own `Memberships` chip. Net Revenue = sum of the Payment Modes chip.
- **Group booking** (Booking Ribbon `Guests` 1–6, booking-form.js section 18b): Guests = 1 is unchanged (couples = 1 room + 2 therapists = one booking with a 2nd therapist). 2+ → `aGroupRender` adds a Guest 1 room picker (`#aRoom1`) and per-guest blocks `aG{k}Name/Srv/Time/Room/Ther/Ther2` (name defaults to "<Guest 1 Name> (Guest k)", therapists from `thCandidates`, auto-pick avoids therapists already used by other guests). The payment section and `#aGroupTotal` show the **Combined Group Total** (`aFormNet`). `dvAddBooking` creates Guest 1 with `[[GRP:<id>:PRIMARY]]` (+ split tag) and each guest via `aCreateOne` with `[[GRP:<id>:CHILD]]`, the same payment mode, no add-on/discount, then `assign_room` / `assign_therapist`. Membership is refused as a group payment. If a guest fails to save, Guest 1 is kept and the alert says which guest to add separately.
- **Group billing**: `bkNet(b, rows)` = PRIMARY own net + its CHILD bookings' nets; CHILD = ₹0 (used by `computeGstAmt`, `pendingBalance`, `paymentModeTotals`, `dvKpi`, `dvList`). Cards: PRIMARY shows `GROUP (N)` (+ PENDING while unpaid), CHILD shows `GROUP · Paid via Guest 1` (never PENDING) and keeps its own Edit / End Therapy / No-Show. A CHILD's `Billing` button opens Guest 1's drawer, which shows the combined banner; saving there also calls `update_booking_billing` on each CHILD with the same mode (revenue still counted once). Ledger: CHILD row = ₹0 "Paid via Guest 1".
- **Known limitations**: changing a CHILD's duration/therapy later does not mark Guest 1's extra balance as pending (edit Guest 1's billing); cancelling Guest 1 leaves the children billed on nobody (their Billing button explains this); the legacy (Thalasso) insert has no payment column, so on legacy the group payment lives only on Guest 1.
- verify-today Area 12 (Admin rename, redemption exclusion + sales inclusion, form rpc args, template / CSV / .xlsx (stored + deflate) parsing, preview badges, branch-locked import payload, group creation, no double count, child billing sync, cards + ledger) → **260 PASS, 0 FAIL**.

**Front-desk memberships, Admin redesign and room management (after `30efff5`):**
- **Day View "+ Membership"** (`#dvMbrBtn` in the header tools, also `#mbrNewBtn` in the membership section) → inline drawer `#dvMbrDrawer` at the top of the Day View (`dvMbrOpen` / `dvMbrClose` / `dvMbrSave`, admin.js). Shown to every logged-in staff role on v2 (`dvApplyRole`); hidden on the legacy backend and after logout. The branch is locked to the Day View branch (asks for a single branch when "All" is selected). Fields `dmbHolder · dmbPhone · dmbCode · dmbType · dmbAmt · dmbPayMode · dmbSessions · dmbRemaining · dmbPurchase (default today) · dmbExpires · dmbKind`. Save → `save_membership_purchase` (allowed for any staff of the branch via `private.staff_ok`); an Amount > 0 sale dated today is pushed into `DV.mbrSales` and `dvKpi()` re-renders at once (Net Revenue · Memberships · Payment Modes), the drawer closes and the day reloads from the database. Refusals stay in the drawer (`#dmbMsg`).
- **Admin sub-tabs** (`adTab('services'|'rooms'|'members'|'therapists')`, state `MP.adTab`): `Services & Pricing` · `Rooms & Hours` · `Memberships & Import` · `Therapists`; one section (`#adSec_*`) visible at a time, full-width layout, Warm Sand & Sage CSS (`.ad-tabs`, `.ad-toolbar`, `.ad-pill`, `.ad-2col`, `.mp-grid`, `.mp-card`, `.mp-dur`).
  - **Services & Pricing**: toolbar = Branch/Menu switcher `#mpMenuSel`, search `#mpSearch`, category pills `#mpCatPills` (All + distinct categories of that menu), `+ Add` (`mpAddForSelected`), Reload, Save changes. Filter state `MP.filter {menu,q,cat}` (`mpFilter`). `mpRender` draws a 2-column card grid at ≥1200px; each therapy card has ALL durations on one row as chips `[60m ₹[price] ✓] [90m ₹[price] ✓] [+ Duration] [Edit]` (chip id `mpRow_<optionId>`, dirty = `.mp-dur-dirty`, off = `.mp-dur-off`). Saving is unchanged (`mpEdit` / `mpSave`, `mpOpenDur`, `mpOpenEdit`).
  - **Rooms & Hours**: Room Management card (`#rmCard`, branch picker `#rmBranch`) + the existing hours card side by side. Memberships & Import: form and importer side by side. Therapists: read-only directory per branch (`adTherapistsLoad`, `therapists` table) + "Add to today's roster" (opens the Day View `#thAdd` form).
- **Room management** (admin.js `rmRender` / `rmEdit` / `rmSaveNames` / `rmAdd` / `rmRemoveLast` → `rmPersist`): one name input per room (`rmName_N`, blank = "Room N", ≤ 40 chars), `+ Add Room` (saves at once), `Remove` only on the LAST room via the two-click inline arm (`dvArmThen`, no `confirm()`), `Save room names`. Bookings keep storing the room NUMBER, so renaming never moves a booking.
  - **DB migration `supabase/migrations/20261206000100_branch_room_names.sql` (must be run in Supabase)**: `branches.room_names text[]`, rpc `manager_update_branch_rooms(p_branch_id uuid, p_rooms int, p_room_names text[])` (owner/manager, 1–30 rooms, refuses `room_in_use` when a removed room has a confirmed booking today or later) and `get_catalog` now returns `roomNames` per branch. Missing rpc → the card says to run this migration.
  - Client: `ROOM_NAMES` + `roomName(locId, n)` + `applyBranchRooms(locId, rooms, names)` (state.js). `loadLiveCatalog()` applies the live `rooms` / `roomNames` (tenant.json `rooms` / optional `roomNames` = fallback). After a save, `ROOMS` / `ROOM_NAMES` are patched and `dvGrid()` / `dvList()` re-render, so the Room View columns and names change immediately. Names are used in the Room View header, room picker, Edit drawer room list, ledger, group-booking room pickers and room errors. Adding a room also raises the branch capacity used by the database overbooking check (`branches.rooms`).
- verify-today Area 13 (Day View drawer + header revenue, front-desk visibility, Admin sub-tabs, compact 2-column / inline-duration services grid + toolbar filters, room rename / add / two-click remove / room_in_use / live catalog names, migration) → **288 PASS, 0 FAIL**.

**Branch hours persistence (after `b1ab1d3`):**
- **Save Hours** (`mpSaveHours`, Admin → Rooms & Hours) now resolves the branch UUID with `expResolveBranchUuid(code)` (same lookup as room / membership saves; legacy returns the code) before calling `manager_update_branch_hours(p_branch_id uuid, p_open_min, p_close_min)` — previously it sent the short code and failed with a uuid syntax error on v2. The rpc writes `branches.open_min` / `close_min` (close up to 1800 = 06:00 next day; "Next day" checkbox adds 1440). Refusals (`forbidden` / `not_found` / `invalid`) are explained; a close later than 06:00 next day is refused before the call. On success: in-memory hours patched (`applyBranchHours`), `loadLiveCatalog()` re-reads the database, the hours editor re-renders and, for the Day View branch, `dvGrid()` / `aUpdateEnds()` redraw at once.
- **Live hours on every load**: `loadLiveCatalog()` (guest page start + staff console `dvGate`) applies each branch's `openMin` / `closeMin` from `get_catalog` through `applyBranchHours(locId, openMin, closeMin)` (state.js; invalid values ignored, tenant.json stays the fallback / legacy source). `openOf()` / `closeOf()` therefore return the database hours for the Room View timeline, the guest time-slot generator (`renderTimeSlots`) and the walk-in / group checks.
- `minsToText` wraps past midnight (1470 → "12:30 AM", was "12:30 PM").
- verify-today Area 14 (uuid argument, 600/1470 past-midnight save, Room View redraw, refusals, live hours override + invalid ignored, minsToText) → **298 PASS, 0 FAIL**.

**Manager & Front-Desk Operations Guide (after `597f541`):**
- **`docs/manager-guide.html`** is the single source: a standalone Warm Sand & Sage page with print CSS (`@page A4`, `print-color-adjust: exact`, one section per page). Open it in Safari → File → Export as PDF (or Print → Save as PDF) for a client hand-out. Sections: 1 quick start & live numbers · 2 therapist attendance & rotation · 3 phone / walk-in / couples / group bookings · 4 Room View cards, Edit / Billing / End Therapy / No-Show / Cancel, Table View, CSV · 5 sell / redeem / import memberships · 6 Admin (Services & Pricing, Rooms & Hours, Memberships & Import, Therapists) · 7 daily checklist & quick answers. Tenant-neutral text (LaBella-only GST is labelled).
- **`MANAGER_GUIDE.md`** = Markdown copy of the same text. When the guide changes, edit the HTML first and mirror it in the Markdown.
- **In-app Guide**: `scripts/build.mjs` `readGuide()` copies the block between `<!-- GUIDE:START -->` and `<!-- GUIDE:END -->` into `{{{guideHtml}}}` → `#mgBody` inside the body-level modal `#mgModal` (z-70, above `#dvModal`). The block must not contain double curly braces or `<script>` (the build fails if it does). Top-bar button `#dvGuideBtn` sits right after the Day View / Admin tabs, outside `#dvTools`, so front desk and the Admin view both have it. room-view.js: `dvGuideOpen` / `dvGuideClose` / `dvGuideIsOpen` (Escape and backdrop click close), `dvGuidePrint` adds `body.mg-printing` so `@media print` hides everything except the guide, removed on `afterprint`.
- `scripts/build.mjs` `minsToText` now wraps past midnight too: the guest page's static "Operating Hours" / "Capped at" text for Thalasso (close 1470) read "12:30 PM", now "12:30 AM".
- verify-today Area 15 (guide page + palette + print CSS + all topics and the 9 import columns, Markdown mirror, verbatim injection, button position, open / close / print-only, build-time past-midnight label) → **312 PASS, 0 FAIL**.

**Hotfix 2026-12-08 — room stayed busy after End Therapy (on `main`):**
- Cause: `end_therapy` set only `actual_end_min`; the room / therapist exclusion constraints still used `block_end_min` (end + 5-min buffer) and `end_min`.
- **DB migration `supabase/migrations/20261208000100_fix_ended_session_room_release.sql` — must be run in every Supabase project; the Netlify deploy alone does not fix it.** Ended sessions occupy `[start_min, actual_end_min)` with 0 buffer (existing ended rows are back-filled). Also updates `end_therapy` (after-midnight minutes), `reschedule_booking`, `adjust_session`, `get_busy_v2`. Not executed against a database before commit.
- Normal (not ended) back-to-back sessions still need the tenant `buffer_mins` gap in the database.
- Client: one room assignment at a time (`dvRoomSaving`); overlapping Unassigned cards sit side by side (`dvLanes`); ended cards shrink under a following booking (`dvEndedHeight`); smaller header KPI pills.
- verify-today Area 18.

**Biometric receiver (Cognitive Systems component, branch `biometric-receiver`, folder `biometric-receiver/`):** ZKTeco ADMS receiver deployed as its OWN Netlify project `cognitiveadms` → https://cognitiveadms.netlify.app (base directory `biometric-receiver`, production branch `biometric-receiver`; renamed from cognitive-biometric-receiver because the ZKTeco keypad has no hyphen), independent of the scheduler sites. See `biometric-receiver/README.md` (incl. "Device authentication: limits and the plan for more branches"). Device registry = Blobs records + `devices.seed.mjs` fallback; `/admin/devices` adds machines without a rebuild. Protections: enabled serial, HTTPS only, IP allow-list (exact IPs or IPv4 CIDR, `ipPolicy:'pin'`), Netlify + per-device rate limits, 256 KB cap, replay window, dedupe key `sha256(sn|pin|time|status|verify)[:40]`; fingerprint templates / photos / user records / operation logs are dropped unread (templates never leave the machine). Public `/status` = connectivity only; per-record detail needs `Authorization: Bearer $RECEIVER_ADMIN_TOKEN` (header only, never the query string). verify-today Area 19. NOTE: the old demo console (`demo--booklabellaluxury`) uses the SAME Supabase project as production LaBella — never write test attendance through it; use the Aura demo below.

**Fingerprint check-in pilot — isolated Aura demo (working end to end, 2026-12-10):**
- **Chain:** K40 Pro scan → `cognitiveadms` receiver (stores only allowed test PINs, forwards each new punch once) → rpc `biometric_checkin` in the ISOLATED demo database → `therapist_days` → live console via Supabase Realtime (no refresh). Measured: scan → database ≈ 11 s.
- **Demo database:** Supabase org **"Cognitive Demo"** (FREE plan, separate from the Pro org "Cognitive Systems" so there is no extra cost), project **aura-demo**, ref `qryobcwajikgjwlwuyvp` (Tokyo, Nano). All 27 migrations applied (hash-checked), then `supabase/seed_demo.sql` (untracked, synthetic Aura tenant `demo`, 2 branches south_ext / cyberhub), then `supabase/demo/biometric_checkin.sql`. No La Bella / Thalasso data. Only auth user = the owner's own email login (created by the user), `staff` role owner of tenant `demo` (both branches). Seed client phone numbers look like real mobiles — never use WhatsApp/SMS on demo clients.
- **Demo site:** Netlify project **`cognitive-aura-demo`** → https://cognitive-aura-demo.netlify.app/#staff (branch `demo`; env `TENANT=demo`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` — anon key only, not marked secret, never the service_role key). Private: Netlify team visitor protection (sign in to Netlify first). Branch to use: **South Extension**. Feature switch `liveRoster` is ON only in `tenants/demo/tenant.json`; OFF for labella and thalasso (`FEATURE_KEYS` in build.mjs; `thLiveWatch()` in roster.js subscribes to `therapist_days` changes for the branch, 300 ms debounced `dvLoad()`).
- **Receiver → demo link:** `devices.seed.mjs` pilot has `forward: { url: 'https://qryobcwajikgjwlwuyvp.supabase.co', anonKeyEnv: 'DEMO_SUPABASE_ANON_KEY' }`, `allowedPins: { '9001': 'ABTest', '9002': 'Abd' }`, `mode: 'test'`. cognitiveadms env: `DEMO_SUPABASE_ANON_KEY` (set by the user). `RECEIVER_ADMIN_TOKEN` is NOT set → admin API and record detail are off (fails closed). Device secret: generated by the receiver in Blobs `secrets/<SN>`, only its sha256 is in `biometric_devices.secret_hash` (provisioned in advance — no trust on first use). A wrong/unprovisioned secret → `unauthorized` → the punch stays pending in the receiver and the monitor retries; nothing is lost. A test fails if the receiver ever points at a client database ref.
- **Database objects:** since 2026-12-10 aura-demo runs the production migration `supabase/migrations/20261211000100_biometric_attendance.sql` (the demo-only objects from `supabase/demo/biometric_checkin.sql` were dropped). Pilot re-registered there by SQL editor: device on branch south_ext, links 9001 → ABTest, 9002 → Abd, branch switch on. `therapist_days` is in the `supabase_realtime` publication.
- **Scan rules (results stored per punch):** first scan today → `checked_in` (arrival = scan minute; rotation by arrival then seq) · another scan < 10 min after arrival → `already_in` (nothing changes) · scan ≥ 10 min after arrival → `checked_out` (shift_end = scan minute, even if sessions are still booked; bookings stay assigned) · any scan after logout → `logged_out` (only a manager's Reopen / arrival edit brings them back) · also `duplicate`, `disabled`, `before_enabled` (punches older than the branch switch-on never activate anyone), `unmapped`, `not_today`, `future`, `on_leave`, `unauthorized`, `bad_request`. Managers are not linked; manual login stays available. Also `out_of_order`, `superseded` (older than a manual change) and `held_late` (delivered > 15 min after the scan; kept for reconciliation). **22 database checks** in `supabase/tests/biometric_attendance_test.sql` (ends with `ERROR: ALL 22 BIOMETRIC ATTENDANCE CHECKS PASSED (all changes rolled back)`).
- **Physical test done:** ABTest and Abd both scanned in and turned green live, over the salon Wi-Fi with the hotspot off.
- **Reset a therapist for a new test (aura-demo SQL editor):** `delete from public.therapist_days where date = (now() at time zone 'Asia/Kolkata')::date and therapist_id in (select id from public.therapists where name in ('ABTest','Abd'));` · switch: `select public.biometric_set_branch('south_ext', false|true, 'demo');`
- **Applying SQL to aura-demo:** done through the Supabase SQL editor in the browser pane, files fetched from raw.githubusercontent.com pinned to a commit and sha256-checked in the page (localhost fetch and clipboard paste are blocked there). Re-running the whole `biometric_checkin.sql` resets today's ABTest/Abd rows — to change only the rule, apply just the `create or replace function public.biometric_checkin` part.

**Pilot branch network (La Bella Defence Colony; exact values are kept privately, outside git):**
- Machine on the branch Wi-Fi with a fixed LAN address and DNS 8.8.8.8, set under **COMM → Ethernet with DHCP OFF** (the only screen with a DNS field; Wi-Fi and Ethernet share one IP config). Root cause of the earlier failure: the machine kept the phone hotspot's DNS, so it joined the Wi-Fi but never sent a request. Cloud Server Setting: ADMS, domain name ON, `cognitiveadms.netlify.app`, proxy OFF, HTTPS ON.
- Receiver allow-list: the branch's observed public IP (not verified static) + a **TEMPORARY mobile-carrier block** as hotspot rollback — remove after a stable week. IP changes are approved remotely (`approve-ip`).
- Rollback to hotspot: on the machine switch DHCP back ON and select the hotspot.
- Router reservation for the machine's address: instructions kept privately; needs approval and the owner's router login.

**Reliability, monitoring and remote management (LIVE on cognitiveadms since 2026-12-10 21:05 IST; 7-day endurance test running):** see `docs/biometric/reliability-and-operations.md` (rules, audit, monitor + alerts, cost, commands, remote IP approval §7a, network options, endurance plan with branch-manager messages, repo exposure and private-repo assessment, blockers), `docs/biometric/telegram-setup.md`, `docs/biometric/install-guide.md`, `docs/biometric/command-centre-plan.md` (Command Centre = Next.js app in `~/Desktop/ cognitive-command-centre` — note the leading space in the folder name; module plan only, no change there yet). Facts: **Netlify env var changes apply only after a redeploy** (verified) → routine config lives in Blobs (devices, networks, Telegram chat, commands). Monitor `MONITOR_ENABLED=1`, every 5 min, ~1.4 s/run. Alerts: Telegram adapter (`TELEGRAM_BOT_TOKEN` env secret + chat linked by one-time code into Blobs `config/telegram`) and/or `ALERT_WEBHOOK_URL`; watchdog on machine heartbeats reports a silent monitor. Per-day records in `state/<SN>.days` (heartbeats, intervals, disconnections explained/unexplained, op-hours uptime, IP changes, rejections, deliveries, measured cost) + `health/<SN>.days` (monitor checks, DB probes); `GET /admin/devices/<SN>/daily?date=`; Telegram summary after 00:05 IST. New IPs never trusted on the serial: `ip-confirmation` link → branch contact on branch Wi-Fi → (pre-authorised) approval; `approve-ip` needs that confirmation; `learn`/`off` policies removed. Branch hours La Bella 11:00–00:30 (`opHours {open:660, close:1470}`), restart only outside. Commands opt-in per machine (`allowCommands`), `notBeforeMin` window, observed effect + `verified`. `/admin/fleet` for the Command Centre (`RECEIVER_READONLY_TOKEN` allowed). Admin token for this Mac: private file `~/.cognitive/receiver-admin-token` (never printed; owner pastes it into Netlify). Real pilot record kept outside git in `docs/private/` (now in `.gitignore`); committed seed is synthetic, but the deploy branch `biometric-receiver` still carries the old seed until the record is loaded into Blobs.

**WhatsApp therapist-group message (on `main`):** icon at the top-right of Room View cards (hidden once ended) and a `WhatsApp` button in the Edit drawer → `dvWhatsApp` copies `dvWaText(b)` and opens `web.whatsapp.com/send?text=…`; staff pick the centre's group and send. No guest name / phone in the message. No DB change.

---

## 1. THE GOAL

Multi-tenant SaaS booking, room-management, therapist-roster, and owner-analytics platform for:
- **Thalasso Luxe** (4 branches across South Delhi — Vasant Vihar, Defence Colony, Greater Kailash, MG Road Sultanpur; GST-inclusive pricing, 0% digital GST)
- **LaBella Luxury Spas** (2 branches — Defence Colony, Connaught Place; 5% GST added on non-cash payments only)

**Core Capability:** Guests select sanctuary/branch → therapy → date/time → therapist → payment (card or cash), while owners see real-time room occupancy, therapist roster, and revenue analytics with GST compliance (Thalasso: 0%, LaBella: 5% on card/digital only).

---

## 2. WHERE THINGS CURRENTLY STAND

**Live on `main` (deployed):**
- ✅ **Booking form layout A–P** (fields ordered: branch, therapy, date, time, duration, name, phone, therapist selection, addons, notes, payment mode, final price with GST)
- ✅ **Single top branch selector** (no duplicate branch selector in form)
- ✅ **Zero room buffer** (`bufferMins: 0` for both tenants; sessions can run back-to-back)
- ✅ **2nd therapist name resolution** (both Thalasso legacy + LaBella v2 backends resolve therapist names, avoid "ID-only" display)
- ✅ **Left-side Unassigned Room View** (Real-time room status with duration, PENDING badge for awaiting-payment bookings, 1-click room assign & booking jump)
- ✅ **Pending-payment revenue gate** (bookings held until payment captured; "PENDING" badge prevents double-assign)
- ✅ **2-part split payments** (`[[SP:mode1:amt1:mode2:amt2]]` encoded in `notes`; e.g., `[[SP:card:3500:cash:1500]]` = ₹3500 card + ₹1500 cash)
- ✅ **LaBella 5% GST on non-cash portions only** (`computeGstAmt()` applies GST only to card/digital/cheque, not cash)
- ✅ **Persistent roster with editable arrival times** (therapist list shows current arrival, staff can update expected arrival for next slot)
- ✅ **Smart auto-assign by fewest completions + earliest arrival** (system prioritizes therapist with fewest sessions completed today, then by earliest expected arrival time)

**All Batch 1 + Batch 2 features now merged to `main`:**
- ✅ **Desktop full-width layout** (removed `max-w-6xl` cap; Room View, Roster, Bookings List use full screen width with `px-4 md:px-8` padding)
- ✅ **New Booking Form: locked to today + banner** (no center/date inputs; `aDate` hidden & locked to today; banner shows active branch + today's real date, e.g. `Booking for: Defence Colony · Tue, 01 Dec 2026`)
- ✅ **True-minute proportional Room View — flexbox multi-column** (`dvGrid()` rebuilt as sticky-header flexbox: `76px` Time column + `flex:1; min-width:140px` Unassigned/Room columns; body uses `display:flex` row with explicit `60px` per 30-min time slot; data columns use `repeating-linear-gradient` gridlines every 60px; booking blocks positioned `position:absolute; left:3px; right:3px; top:(start_min-openMin)*2px; height:max(duration*2-2,24)px`; full desktop width, no horizontal scroll needed for centres with many rooms)
- ✅ **Single-click vs double-click on Unassigned** (220ms `clearTimeout` timer: single-click → room picker, double-click → `dvJumpToBooking()`)
- ✅ **Hide/Show Roster toggle** (matching the Room View toggle button)
- ✅ **Daily Auto-Rollover** (when today's roster is empty on load, copies all active therapists from most recent previous date with `arrival_min = null`; blank `--:--` time input)
- ✅ **Not Arrived / Off Duty** status for null-arrival therapists (excluded from auto-assign and therapist dropdowns until reception enters arrival time)
- ✅ **Auto-Assign Count Fix** (`thCandidates()` now counts `confirmed + completed + ended` bookings today for `todayCount ASC, arrival_min ASC` ranking)
- ✅ **Excel-style compact booking table** *(superseded in `c588d31`: now a read-only 8-column ledger, see §0)* (`dvList()` redesigned from tall multi-line cards to 1-row-per-booking `<table>`; columns: Time & ID | Client & Phone | Therapy & Mins | Room | Therapist(s) | Amount & Payment | Actions; inline Room dropdown, 💳 Billing, ■ End buttons; secondary actions in ⋯ More dropdown; `id="bk-{id}"` on each `<tr>` for `dvJumpToBooking()` scroll+highlight)
- ✅ **Click client name to edit inline** (clicking name in table row replaces it with an `<input>`; Enter saves to Supabase `bookings.name`, updates in-memory list, re-renders dvList+dvGrid; Escape cancels; no modal needed)
- ✅ **Partial payment & balance due on upgrades** (`[[PAID:amt:mode]]` metadata tag in `notes`; when therapy/duration upgraded with existing payment, prior paid amount preserved; `Amount & Payment` cell shows `Paid ₹X · ₹Y Pending`; room-view PENDING badge on balance bookings; billing panel shows partial banner and pre-fills balance; GST applied only to new non-cash balance portion; dvKpi NET REVENUE counts already-collected partial amounts)

**Modularisation DONE — `src/app.js` is now `src/js/*.js`** (see file map in section 3). `scripts/build.mjs` concatenates them in exact order into one classic script `dist/app.js` (no ES modules, no runtime imports). All globals are shared; order only matters for load-time statements.

**2nd-therapist name resolution:** `TH.therapistMap` (`{id: name}`, all branches, filled in `thLoad()` from the `therapists` table) + `therapistNameById(id)` in `utils.js` (roster -> map -> `'Unknown Therapist'`, never a UUID) used by `dvList`, `dvGrid`, `dvCsv`. The Therapist(s) cell shows `2nd: <name>` when only `therapist_id_2` is set.

**Room picker (Unassigned single-click):** `dvOpenRoomPicker(id, anchorEl)` mounts ONE `position:fixed; z-index:9999` popover on `document.body` (positioned from `getBoundingClientRect()`), so no grid block shifts. Lists Room 1..N with Free/Busy; closes via `dvCloseRoomPicker()` on outside click, Escape, Cancel or after `dvAssignRoomFromGrid()`. State vars live in `state.js`.

**Upgrade balance tracking:** `applyUpgradeBalanceMeta(booking, newGrossPrice)` in `utils.js` (pure) is used by BOTH `dvDurSave()` and `dvRescheduleSave()` (the latter re-reads the new price from `bookings` after `reschedule_booking`). If already-paid > 0 and new net > paid: notes = clean notes (old `[[SP]]` stripped) + `[[PAID:amt:mode]]`, `payment_method='pending'`, alert `Updated! ₹X already paid — ₹Y Pending payment.`

**`bookings_check` violation (needs a DB migration — NOT yet applied to live):** the live error `violates check constraint "bookings_check"` is the auto-named unnamed check from migration 0003, `check (end_min > start_min and end_min <= 1440)`. Migration 20261127000100 tried to relax it to 1470 but dropped the wrong names (`bookings_end_min_check`/`bookings_end_min`), so the ≤1440 limit is still live and rejects any session ending after 12:00 AM (Change Duration / Change Therapy-Time, or hours set past midnight). It is unrelated to payment_method/paid columns (payment-only updates satisfy every constraint). **Fix:** run `supabase/migrations/20261201000100_fix_bookings_check_midnight.sql` in the Supabase SQL editor of each affected database (safe/idempotent). Verify first with `select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid='public.bookings'::regclass and contype='c';`. Until applied, the app shows an explanatory message (`bookingDbErrorText()` in utils.js) instead of the raw SQL error. `verify-today.mjs` mirrors the bookings constraints (`validateBooking()`, modes `pre`/`post` migration).

**Stacking:** Day View Console bar is `sticky top-0 z-30`; `#dvGridWrap` is an isolated context (`position:relative; z-index:1; isolation:isolate`); Room View sticky header z-5, blocks z-2, room picker z-9999 on `document.body`.

**Roster rollover fix ("0 of 40 registered"):** root cause = `therapist_days.arrival_min` is `NOT NULL` in the v2 schema (0002) but rollover inserts `arrival_min = null`; the insert failed and the error was ignored. Fix: `alter table public.therapist_days alter column arrival_min drop not null;` appended to `supabase/migrations/20261201000100_fix_bookings_check_midnight.sql` (**run it in Supabase; if you already ran the file earlier, re-run just that statement — it is idempotent**). `thLoad()` now rolls over when `DV.date >= today` and the roster is empty, copies only the most recent previous day's active therapists, uses `upsert(..., {onConflict:'therapist_id,date', ignoreDuplicates:true})`, re-reads the day, and shows any failure in a red banner in the roster panel (`TH.rolloverErr`). `tenant_id/branch_id/seq` are filled by the `roster_fill` trigger so they are not sent. Caveat: DB function `assign_therapist` compares `start_min < arrival_min`; with NULL arrival that is NULL (not 'not_arrived'), so only the UI excludes not-arrived therapists — consider hardening the function later.

**2nd therapist = type-to-search:** New Booking `#aTher2` is a text `<input list=aTher2List>` + `<datalist>` of ARRIVED, free therapists (excluding the primary). `resolveTherapistByName()` (utils.js): case-insensitive exact, else unique prefix; ambiguous/unknown blocks the booking with a message; blank = none. Legacy (non-v2) backend now assigns the 2nd slot via `assign_therapist(p_slot:'secondary')` right after insert. *(Superseded in `c588d31`: on an existing booking, Therapist 2 is now edited in the Room View Edit drawer, see §0.)* Previously, on a booking row, "Assign 2nd" (⋯ menu) or clicking the `+Name` opened an inline panel (input+datalist, Save / Clear (remove) / Enter); empty = `therapist_id_2 = null` via `assign_therapist(null,'secondary')`, then `dvLoad()` (→ `thLoad()` roster availability, `dvList`, `dvGrid`).

**RLS: staff cannot UPDATE `bookings` directly (v2):** migration 0008 grants authenticated staff `update (status)` only; every other booking change must go through a SECURITY DEFINER rpc. Upgrade metadata (`[[PAID:amt:mode]]` + `payment_method='pending'`) is now written by `public.mark_booking_upgrade_pending(p_booking_id, p_notes)` (`supabase/migrations/20261202000100_mark_booking_upgrade_pending.sql`, **run it in Supabase**): auth.uid() + `private.staff_ok` + confirmed-only (same pattern as `update_booking_billing`), validates the PAID amount (1..net total), refuses membership-paid bookings (`membership_booking`), granted to `authenticated` only (revoked from `anon`: the function needs a logged-in staff user anyway). Client: `persistUpgradeBalance()` in utils.js, used by `dvApplyDuration` and `dvApplyReschedule` (formerly `dvDurSave` / `dvRescheduleSave`); falls back to the old direct update only if the function does not exist (legacy DB). `verify-today.mjs` mock denies direct bookings updates on v2 with `permission denied for table bookings`.

**Guest-name edit + billing notes via rpc (fixed):** `supabase/migrations/20261202000200_booking_name_and_notes_rpcs.sql` (**run it in Supabase**) adds `public.update_booking_guest_name(p_booking_id, p_name)` and `public.update_booking_notes(p_booking_id, p_notes)` (SECURITY DEFINER, auth.uid() + `private.staff_ok`, revoke anon / grant authenticated). Client helpers in `utils.js`: `bookingRpc()` (rpc first; direct-update fallback ONLY when the function is not installed, i.e. legacy DB; every failure is returned as text) → `persistUpgradeBalance`, `persistGuestName` (`dvGuestNameSave`), `persistBookingNotes` (`dvBillingSave`: persists `[[SP]]`, clears `[[PAID]]`, and now ALERTS if the notes write fails instead of ignoring it). No direct `bookings.update` remains except status changes (`dvMark`, column-granted) and the legacy fallbacks. verify-today runs all of this against the strict v2 RLS mock: 0 FAIL, 0 WARN.

**Tech Stack:**
- Frontend: Vanilla JavaScript (no frameworks), Supabase real-time subscriptions
- Backend: Dual support — Thalasso uses `legacy` schema (single-tenant), LaBella uses `v2` schema (shared multi-tenant)
- Build: `TENANT=<slug> node scripts/build.mjs` (tenant-aware bundling, injects config at build time)

---

## 3. ACTIVE FILES

| File | Purpose |
|------|---------|
| `src/js/state.js` | (1) Tenant config/consts, branches, menus, `bookingState`, and all shared mutable globals: `DV`, `TH`, `MP`, `EXP`, click/refresh timers |
| `src/js/utils.js` | (2) `pad2`, `money`, `esc`, `minsToText`, split-payment (`[[SP:..]]`) + partial-paid (`[[PAID:..]]`) helpers, `computeGstAmt`, phone cleaning |
| `src/js/booking-form.js` | (3) Guest flow (steps 1-4, holds, .ics) + staff walk-in form: `dvAddBooking`, GST preview, split UI, client-code / membership lookup |
| `src/js/room-view.js` | (4) Day View console, `dvLoad`, `dvKpi`, `dvGrid`, `dvList`, room assign, duration/reschedule, end therapy, CSV |
| `src/js/roster.js` | (5) `thLoad`, rollover, `thCandidates`, auto-assign, arrival edits, shift end/reopen |
| `src/js/billing.js` | (6) `dvBillingToggle/Save`, billing split helpers, billing-panel membership lookup |
| `src/js/admin.js` | (7) Owner/manager: menu & prices editor, branch hours, expenses ledger, memberships panel |
| `src/index.template.html` | Shared HTML template; build script injects CSS, config, Supabase SDK |
| `tenants/thalasso/tenant.json` | Thalasso config: 4 branches, `GST_PCT: 0`, `bufferMins: 0`, legacy backend |
| `tenants/thalasso/catalog.json` | Thalasso service menu (therapies, durations, prices) |
| `tenants/labella/tenant.json` | LaBella config: 2 branches, `GST_PCT: 5`, `bufferMins: 0`, v2 backend |
| `tenants/labella/catalog.json` | LaBella service menu (treatments, durations, prices) |
| `scripts/verify-today.mjs` | Zero-dep verification (node:vm + fake DOM + mocked Supabase): builds thalasso+labella to a temp dir and checks 11 feature areas (Area 11 = Ops Command Center redesign); prints PASS/FAIL with src/js file:line; exit 1 on failure |
| `scripts/build.mjs` | Multi-tenant bundler; `JS_MODULES` array defines concat order (state, utils, booking-form, room-view, roster, billing, admin); injects config into `dist/` |
| `supabase/migrations/` | Database schemas (legacy & v2) |

**Build Commands:**
```bash
TENANT=thalasso node scripts/build.mjs  # Builds Thalasso dist/
TENANT=labella node scripts/build.mjs   # Builds LaBella dist/
```

---

## 4. CHANGES MADE

**Latest 4 commits:**

1. **`7ad3e38` (HEAD → main)**  
   `feat: 7 upgrades - therapist name, room view UX, pending revenue, split payments, LaBella GST, editable arrival, smart auto-assign`
   - Therapist 2nd name fallback, Room View redesign, Pending-payment revenue gate
   - Split payment support: `[[SP:card:3500:cash:1500]]` in `notes`
   - LaBella 5% GST on card/digital/cheque only: `computeGstAmt()` logic
   - Persistent therapist roster with editable arrival times
   - Smart auto-assign: fewest completions → earliest arrival

2. **`88fa440`**  
   `feat: booking form layout - remove duplicate branch select, A-P field order, additional notes`
   - Removed duplicate branch selector, fields reordered A–P

3. **`5f15b7f`**  
   `fix: past-midnight branch hours for both legacy and v2 tenants`
   - Fixed edge case for branches with hours spanning midnight

4. **`7a0f42a`**  
   `fix: restore 7b9c310 baseline; fix dvRescheduleToggle+dvRescheduleSave only`
   - Restored baseline, fixed rescheduling controls

**Key Implementation Details:**

- **Split Payments:** Encoded as `[[SP:mode1:amt1:mode2:amt2]]` in `notes`. Example: ₹5000 total, split ₹3500 card + ₹1500 cash → `[[SP:card:3500:cash:1500]]`

- **GST Computation (`computeGstAmt()`):**
  - Thalasso: 0% → no GST
  - LaBella: 5% applied to card/digital/cheque only, NOT cash
  - If `mode ≠ 'cash'` then `gst = subtotal × 0.05`, else `gst = 0`

- **Room View + Roster:**
  - Left sidebar shows rooms with occupancy, duration, PENDING badge
  - Roster below shows therapists, completed sessions today, editable arrival time
  - 1-click assign: pick room → auto-select best therapist → book

- **Smart Auto-Assign:**
  - Sort by: (1) fewest completions today, (2) earliest expected arrival

- **Excel-style Booking Table (Batch 2)** *(superseded in `c588d31` by the read-only ledger + Room View drawers, see §0)*:
  - `dvList()` renders a `<table>` with 1 `<tr id="bk-{id}">` per booking + a sibling `<tr id="bk-panels-{id}">` for inline panel injection
  - `dvDurToggle`, `dvRescheduleToggle`, `dvBillingToggle` inject their panels into `#bk-panels-{id} td` (not `insertAdjacentHTML` after a div row)
  - `dvJumpToBooking(id)` finds `#bk-{id}`, adds `bk-highlight` CSS class, opens billing panel via `[data-billing-toggle]`
  - `dvMoreToggle(id)` shows/hides the ⋯ dropdown, auto-closes on outside click

- **Partial Payment Tracking (`[[PAID:amt:mode]]`):**
  - Format: `[[PAID:2500:cash]]` appended to `notes` (alongside existing `[[SP:...]]` if applicable)
  - `parsePaidFromNotes()` / `stripPaidNote()` / `buildPaidTag()` helpers (backward-compatible, no schema change)
  - `dvDurSave()` detects upgrade (new price > old price, payment already collected) and writes `[[PAID:amt:mode]]` + sets `payment_method = 'pending'`
  - `dvBillingToggle()` shows partial banner + pre-fills balance amount in the billing panel
  - `dvBillingSave()` strips `[[PAID:...]]` tag on completion (booking is now fully paid)
  - `dvKpi()` NET REVENUE includes partially-collected amounts; pending shows only the balance

---

### Owner & Manager Dashboard (demo branch, v2 tenants only)
- **DB** `supabase/migrations/20261206000200_owner_dashboard_and_pro_gate.sql` (run it): `tenant_features(tenant_id, pro_dashboard default false)` — owners/managers can only SELECT; ONLY `service_role` can write. Flip it with `update public.tenant_features set pro_dashboard = true where tenant_id = '<uuid>';` (Platform Admin, SQL editor / service key). RPC `get_dashboard_summary(p_start_date, p_end_date, p_branch_id default null)` raises `Access denied: Owner or Manager required` for front desk / anon; returns KPIs, payment split, per-branch split, top services/add-ons, booking sources, discount reasons, daily series, and the Pro payload (`therapist_scorecard`, `peak_bottlenecks`, `retention_alerts`) ONLY when the flag is true (`pro_unlocked:false` + NULL arrays otherwise — gated server-side). Revenue rules mirror `paymentModeTotals` (confirmed only, membership redemptions excluded, group CHILD = ₹0, `[[SP]]` honoured, pending not counted, `membership_sales` added). `[[PAID]]` partial payments are approximated by full net; therapist commission is an estimate at 10% of revenue.
- **UI** `src/js/dashboard.js` (+ `Dashboard` button `#dvTabDash` between Day View and Admin, `#dbView`, `#dbDrawerHost`, `.db-*` CSS in `index.template.html`; `mpShow`/`dvTab` handle the third view). Visible only when `MP.canEdit` (v2 owner/manager) — role value for front desk is `frontdesk`. Click a KPI/Pro card → right drawer (branch comparison, daily SVG trend, top drivers) + `✨ Get Gemini AI Suggestions to Improve`.
- **Gemini** `netlify/functions/gemini-insights.mjs` (`[functions]` in `netlify.toml`): set `GEMINI_API_KEY` in Netlify env; model `gemini-2.5-flash`; client sends only aggregated numbers (branches → "Branch A", therapists → "Therapist N"). No key / error / offline → data-driven benchmark tips (also duplicated client-side in `dbFallbackTips`) so the button always works.
- **Tests** `scripts/verify-today.mjs` Area 16 (role gate, KPI + split render, drawer + Gemini, Pro lock/unlock, function + migration contract). Guide: new subsection under section 6 of `MANAGER_GUIDE.md` / `docs/manager-guide.html`.

### Per-branch Services & Pricing + payment line on Room View cards (demo branch)
- **Per-branch menus** — Admin → Services & Pricing now lists EVERY branch separately (`#mpMenuSel`, value = branch id; `MP.filter.branch`; `mpMenusOrdered()` returns one entry per branch). Branches used to share `branches.menu_id`, so the migration `supabase/migrations/20261206000300_per_branch_menus.sql` (RUN IT) clones each shared menu (services + durations/prices) once per extra branch and repoints that branch; the first branch keeps the original. All editor RPCs / `service_options` updates act on menu rows, so edits are now isolated per branch, and `get_catalog` (already returns `menu` per branch) feeds each branch's own menu to the guest booking page and the Day View. Until the migration runs, a still-shared menu shows `⚠ shared menu (N branches)` in the selector and Save asks for confirmation.
- **Fix (after the migration ran):** the UI still showed `⚠ shared menu` because `loadLiveCatalog()` (state.js) never copied each branch's live `menu` code from `get_catalog` onto `LOCATIONS`; tenant.json's old shared code stayed, which also meant the booking page / Day View kept using the shared menu. It now sets `loc.menu = br.menu` (when that menu exists in the live catalog) before `indexMenus()`. Reload the console after login to pick it up.
- **Payment line** — `dvCardPayText(b, rows)` in `room-view.js` renders the 4th card line `.dv-cl4` (below the therapist, above Edit · Billing · End Therapy · No-Show): `Cash - ₹3,500` / `UPI - …` / `Card - …`, split `Cash - ₹2,000 · UPI - ₹1,500`, part-paid `UPI - ₹1,500 · Pending ₹2,000`, unpaid `Pending - ₹3,500`, `Membership`, group guest `Group · Paid via Guest 1`. Billing save → `dvLoad()` re-renders the card. Heights: line 4 shows at ≥96px (with buttons) or 74–83px; 45-min cards keep the buttons, 60-min cards (118px) show all 4 lines + buttons.
- **Tests** — `verify-today.mjs` Area 17 (per-branch switcher, isolated price edit/save, shared-menu warning, migration contract, payment-line formats, order and height rules).

## 5. WHAT FAILED AND WHY (STRICT GUARDRAILS)

**Testing & Validation Rules:**

```bash
❌ NEVER:
  npm test, vitest, jest
  touch node_modules/ or test/
  grep or find across workspace

✅ ONLY USE:
  # FAST VERIFICATION (standard, run after every change; 176 checks, both tenants, no network):
  ELECTRON_RUN_AS_NODE=1 "/Applications/Visual Studio Code.app/Contents/MacOS/Code" scripts/verify-today.mjs
  node --check src/js/<file>.js        # Syntax validation (each module)
  TENANT=<name> node scripts/build.mjs # Build & runtime check
  git --no-pager <cmd>                 # Git with --no-pager
```

**Why?**
- PGlite in `node_modules/` freezes on this 8GB Mac
- `grep`/`find` cause token bloat
- `node --check` + `build.mjs` execution catches JS errors, missing imports, config mismatches

**Cline Task Discipline:**
- 1–2 features per `+` New Task (avoid Anthropic rate-limit retries)
- Always gather full context before implementing
- Always validate: run `node --check` after JS edits, full build for multi-tenant impact

**Schema & Backward Compatibility:**
- NO schema alterations without explicit approval
- Encode new data as backward-compatible fields (e.g., split payments in `notes`)

---

## 6. WHAT'S NEXT

### Open items (2026-12-10, 21:10 IST)
1. **Production fix still to run (user):** `supabase/migrations/20261208000100_fix_ended_session_room_release.sql` in the Thalasso and LaBella Supabase projects.
2. **Owner, next step:** create the Telegram bot and set `TELEGRAM_BOT_TOKEN`; replace `RECEIVER_ADMIN_TOKEN` with the value in `~/.cognitive/receiver-admin-token` (`docs/biometric/telegram-setup.md`). Then (assistant): redeploy → load the pilot record from `docs/private/pilot-device.json` with `PUT /admin/devices/<SN>` → link Telegram + test message → deploy the synthetic seed to `biometric-receiver` → test INFO, CHECK one at a time; ATTLOG_RESYNC and REBOOT after 00:30 IST.
3. Daily endurance summaries for 7 days (from 10 Dec 21:05 IST); record controlled tests with `/note`.
4. Decisions: repository private (assessment in the operations guide §10; no history rewrite without approval); optional healthchecks.io dead-man check (account = approval); remove the carrier block after a stable week; router reservation (no longer urgent).
5. Fingerprint production: NOT activated. Migration, device registration, staff links and branch switch need explicit approval each. No merge to `main`.
6. Netlify credits: each production deploy costs 15 — batch pushes (`demo` pushes rebuild cognitive-aura-demo; `biometric-receiver` pushes redeploy cognitiveadms).

### Module A: Weekly & Monthly Performance Dashboard

**Deliverables:**
- Branch-by-branch revenue breakdown (gross, discounts, net)
- Payment mode split (cash vs card)
- Peak hours heatmap
- Room occupancy %
- Requested Therapist Leaderboard
- Weekly + Monthly views with date picker
- CSV export

### Module B: Owner Major Expenses & CA-Ready 5% GST Accounting

**Deliverables:**
- Fixed expense ledger (category, amount, date, proof)
- Automated GST: 2.5% CGST + 2.5% SGST = 5%
- Payment-mode accounting: separate rows, GST only on card
- CA CSV export (Tally/QuickBooks format)
- Monthly reconciliation summary
- Expense categorization (rent, staff, supplies, marketing, utilities)

**Tech Approach:**
- New table: `expenses` (branch_id, category, amount, proof_url, notes, created_at)
- Extend `booking_payments` or create `payment_audit` RPC
- New RPC: `get_monthly_gst_report(p_branch, p_year, p_month)`
- New page: "Accounting" tab with ledger UI + CSV download

---

## Document Metadata

- **Generated:** 2026-12-01 (§0 updated 2026-12-05 for `demo` commit `c588d31`; biometric pilot, reliability work and docs updated 2026-12-10)
- **Checks:** verify-today → **368 PASS, 0 FAIL**; production migration test on aura-demo → **22 / 22 passed** (twice, with rollback in between)
- **Branch:** `main` (production) · `demo` (staging, UI redesign)
- **Status:** Batch 1 + 2 merged; `src/app.js` modularised into `src/js/*.js` (build verified for thalasso)
- **Next Review:** Module A dashboard
