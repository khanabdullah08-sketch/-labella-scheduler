/* ============================================================
   src/js/room-view.js — Day View console, KPI, room grid, booking table, room/duration/reschedule, end therapy
   Concatenated at build time by scripts/build.mjs (no ES modules).
   ============================================================ */
/* ============================================================
   12. DAY VIEW CONSOLE  (staff only — needs Supabase login)
   ============================================================ */

/* aLocId: always read the active branch from the top Day View Console branch dropdown (dvBranch).
   The duplicate walk-in form branch selector (#aLoc) has been removed. */
const aLocId = () => {
    const v = document.getElementById('dvBranch').value;
    /* Fall back to the first real branch when "all" is selected (edge case: form opened before switching). */
    return (v && v !== 'all') ? v : (LOCATIONS[0] ? LOCATIONS[0].id : v);
};

/* Update the "booking for branch X · Today's date" banner inside the walk-in form.
   New bookings ALWAYS save for today's actual calendar date regardless of dvDate. */
function aUpdateBranchLabel() {
    const el = document.getElementById('aBranchLabel');
    if (!el) return;
    const locId = aLocId();
    const loc   = branchOf(locId);
    const today = new Date();
    const dayStr = today.toLocaleDateString(CFG.locale.numberLocale, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
    el.innerText = loc
        ? ('Booking for: ' + loc.name + ' · ' + dayStr)
        : 'Booking for: (select a branch above) · ' + dayStr;
}
function dvInitPickers() {
    const today = ymdLocal(new Date());
    document.getElementById('dvDate').value = today;
    /* aDate is always locked to today — new bookings always go on today's date.
       The dvDate selector is only for viewing historical data. */
    const aDateEl = document.getElementById('aDate');
    aDateEl.value = today;
    aDateEl.readOnly = true;
    aDateEl.style.display = 'none';   // hide the date input from the form
    document.getElementById('dvBranch').innerHTML = '<option value="all">All branches</option>' +
        LOCATIONS.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('');
    /* aLoc (duplicate branch selector) has been removed — dvBranch is the single source of truth. */
    dvFillSrv();

    const nm = nowMins();
    document.getElementById('aTime').value = pad2(Math.floor(nm / 60)) + ':' + pad2(nm % 60);
    /* aAddonWrap now uses `contents` layout so toggle hidden on the wrapper still works */
    document.getElementById('aAddonWrap').classList[FEATURES.addons ? 'remove' : 'add']('hidden');

    document.getElementById('aSrv').onchange  = () => { aUpdateEnds(); aTherRefresh(); aTher2Refresh(); aGstRefresh(); };
    document.getElementById('aTime').oninput  = () => { aUpdateEnds(); aTherRefresh(); aTher2Refresh(); };
    document.getElementById('aDate').onchange = () => { aTherRefresh(); aTher2Refresh(); };
    document.getElementById('aTher').onchange = aTher2Refresh;
    document.getElementById('aPayMethod').onchange = () => { aGstRefresh(); aMembershipRowToggle(); };
    document.getElementById('aPhone').oninput  = aPhoneAutoCode;
    document.getElementById('aName').oninput   = aGroupNamesRefresh;
    document.getElementById('aClientCode').oninput = aClientCodeTrigger;
    aUpdateEnds();
    aUpdateBranchLabel();

    document.getElementById('dvDate').onchange   = dvLoad;
    /* When the top branch dropdown changes: reload the day view AND refresh the walk-in form
       so that the therapy menu, therapists, and the branch label all update automatically. */
    document.getElementById('dvBranch').onchange = () => {
        dvLoad();
        dvFillSrv();
        aUpdateEnds();
        aTherRefresh();
        aTher2Refresh();
        aGstRefresh();
        aUpdateBranchLabel();
        if (aGroupCount() > 1) aGroupRender();          // rooms / therapies / therapists belong to the new branch
    };
    thInit();

    document.addEventListener('keydown', e => {
        if (e.shiftKey && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); dvGate(); }
        if (e.key === 'Escape' && dvGuideIsOpen()) dvGuideClose();
    });
    if (location.hash === '#staff') setTimeout(dvGate, 300);
    window.addEventListener('hashchange', () => { if (location.hash === '#staff') dvGate(); });
}
/* "13:10" -> 790 minutes. Returns null if blank/invalid. */
function textToMins(v) {
    if (!v) return null;
    const p = String(v).split(':');
    const h = Number(p[0]), m = Number(p[1]);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
}

/* Live "ends 2:10 PM" preview under the staff time field. */
function aUpdateEnds() {
    const el = document.getElementById('aEnds');
    if (!el) return;
    const start = textToMins(document.getElementById('aTime').value);
    const dur   = Number((document.getElementById('aSrv').value || '').split('|')[1]);
    if (start === null || !dur) { el.innerText = 'ends --'; el.className = 'text-[11px] text-sand-800 whitespace-nowrap'; return; }
    const end = start + dur;
    el.innerText = 'ends ' + minsToText(end) + ' (' + dur + 'm)';
    el.className = 'text-[11px] whitespace-nowrap font-semibold ' +
        (end > closeOf(aLocId()) || start < openOf(aLocId()) ? 'text-rose-700' : 'text-emerald-700');
}
function dvFillSrv() {
    const list = menuFor(aLocId());
    document.getElementById('aSrv').innerHTML = list.flatMap(s =>
        s.options.map(o => `<option value="${s.id}|${o.duration}|${o.price}">${esc(s.name)} — ${o.duration}m — ${money(o.price)}</option>`)).join('');
}

async function dvGate() {
    let session = (await sb.auth.getSession()).data.session;
    if (!session) {
        const email = prompt('Staff email'); if (!email) return;
        const password = prompt('Password');  if (!password) return;
        const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
        if (error) { alert('Login failed: ' + error.message); return; }
    }
    let role = null;
    if (V2) {
        const me = await sb.from('staff').select('role').limit(1);
        if (me.error || !(me.data && me.data.length)) {
            await sb.auth.signOut();
            dvApplyRole(null);
            alert('This account is not set up as staff for this site. Ask the owner to add you.');
            return;
        }
        role = me.data[0].role;
    }
    dvApplyRole(role);                       // shows the "Menu & Prices" tab for owner / manager only
    if (V2) await loadLiveCatalog();         // walk-in form uses today's live prices
    document.getElementById('dvModal').classList.remove('hidden');
    let addOpen = true;
    try { addOpen = localStorage.getItem('dvAddOpen') !== '0'; } catch (e) { /* default open */ }
    dvShowAdd(addOpen);
    dvLoad();
}
function dvClose() {
    document.getElementById('dvModal').classList.add('hidden');
    if (location.hash === '#staff') history.replaceState(null, '', location.pathname);
}
async function dvLogout() {
    await sb.auth.signOut();
    dvApplyRole(null);                       // forget the role and any loaded price data
    dvClose();
    alert('Logged out.');
}
/* BOOKING RIBBON: the phone / walk-in form is docked on the left of the Room View. The vertical ribbon tab
   collapses / expands it; collapsed → the Room View takes the full width. */
function dvShowAdd(force) {
    const el = document.getElementById('dvAdd');
    const open = typeof force === 'boolean' ? force : el.classList.contains('hidden');
    el.classList[open ? 'remove' : 'add']('hidden');
    const rib = document.getElementById('dvRibbon');
    if (rib) { rib.setAttribute('aria-expanded', open ? 'true' : 'false'); rib.title = open ? 'Collapse booking panel' : 'Expand booking panel'; }
    const arrow = document.getElementById('dvRibbonArrow');
    if (arrow) arrow.innerText = open ? '◀' : '▶';
    try { localStorage.setItem('dvAddOpen', open ? '1' : '0'); } catch (e) { /* private mode */ }
    if (!open) return;
    /* Whenever the form is opened, sync it with the currently selected top branch. */
    dvFillSrv();
    aUpdateEnds();
    aTherRefresh();
    aTher2Refresh();
    aGstRefresh();
    aUpdateBranchLabel();
}
/* "Show Table View" toggle for the Excel-style booking ledger under the Room View (collapsed by default). */
/* ---- Manager & Front-Desk Guide (top-bar "Guide" button) ----
   The guide text lives in docs/manager-guide.html and is built into #mgBody (scripts/build.mjs → readGuide). */
const dvGuideIsOpen = () => { const m = document.getElementById('mgModal'); return !!m && !m.classList.contains('hidden'); };
function dvGuideOpen() {
    const m = document.getElementById('mgModal'); if (!m) return false;
    dvCloseRoomPicker();
    m.classList.remove('hidden');
    const body = document.getElementById('mgBody'); if (body) body.scrollTop = 0;
    const btn = document.getElementById('mgPrintBtn'); if (btn && btn.focus) btn.focus();
    return true;
}
function dvGuideClose() { const m = document.getElementById('mgModal'); if (m) m.classList.add('hidden'); }
/** Print only the guide (Safari: Print → PDF → Save as PDF). */
function dvGuidePrint() {
    if (!dvGuideIsOpen()) dvGuideOpen();
    document.body.classList.add('mg-printing');
    const done = () => { document.body.classList.remove('mg-printing'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    window.print();                  // blocks until the print dialog closes in Safari / Chrome
    if (!('onafterprint' in window)) done();
}
function dvTableShow(force) {
    const wrap = document.getElementById('dvList');
    const btn  = document.getElementById('dvTableToggle');
    if (!wrap) return;
    const show = typeof force === 'boolean' ? force : wrap.classList.contains('hidden');
    wrap.classList[show ? 'remove' : 'add']('hidden');
    if (btn) btn.innerText = show ? 'Hide Table View' : 'Show Table View';
}
function dvGridToggle() {
    const wrap = document.getElementById('dvGridWrap');
    const btn  = document.getElementById('dvGridToggle');
    if (!wrap || !btn) return;
    const hidden = wrap.classList.toggle('hidden');
    btn.innerText = hidden ? 'Show Room View' : 'Hide Room View';
}
function thGridToggle() {
    const wrap = document.getElementById('thGridWrap');
    const btn  = document.getElementById('thGridToggle');
    if (!wrap || !btn) return;
    const hidden = wrap.classList.toggle('hidden');
    btn.innerText = hidden ? 'Show Roster' : 'Hide Roster';
}

async function dvLoad() {
    DV.date   = document.getElementById('dvDate').value || ymdLocal(new Date());
    DV.branch = document.getElementById('dvBranch').value;
    /* Same day + branch (e.g. after saving an edit): keep the current Room View and its scroll position while reloading. */
    const loadKey = DV.date + '|' + DV.branch;
    if (dvLoad._key !== loadKey) document.getElementById('dvGrid').innerHTML = '<div class="p-6 text-sand-800">Loading…</div>';
    dvLoad._key = loadKey;

    let q = sb.from('bookings').select('*').eq('date', DV.date).eq('kind', 'booking');
    if (DV.branch !== 'all') q = q.eq('loc_id', DV.branch);
    const { data, error } = await q;

    if (error) {
        document.getElementById('dvGrid').innerHTML =
            '<div class="p-6 text-red-700">Could not load. You may need to log in again. (' + esc(error.message) + ')</div>';
        return;
    }
    DV.rows = (data || []).sort((a, b) => a.start_min - b.start_min);
    /* FIX #1: thLoad() MUST run before dvGrid()/dvList() so therapist_id_2
       can be resolved to a name. Run expenses in parallel since it doesn't
       depend on TH.roster. */
    await dvLoadMbrSales();
    await thLoad();
    dvKpi(); dvGrid(); dvList(); expLoad();
}

function dvKpi() {
    const live    = DV.rows.filter(b => b.status === 'confirmed');
    /* NET REVENUE = money actually collected (sum of the Payment Modes chip), so the two always agree:
       - bookings with a confirmed payment mode, plus the already-collected part of partial [[PAID]] bookings;
       - MEMBERSHIP / GC REDEMPTIONS are not revenue (the package was paid when it was sold) — only an out-of-pocket
         split portion (e.g. Membership + Cash for an add-on) counts;
       - GROUP bookings: the PRIMARY (Guest 1) carries the whole group's amount, CHILD bookings count ₹0;
       - MEMBERSHIP SALES (New / Renewed packages with Amount > 0, purchase_date = this day, this branch) are added. */
    const billed  = live.filter(b => !isGroupChild(b));
    const isPendingPm = b => !b.payment_method || b.payment_method === 'pending';
    const paid    = billed.filter(b => !isPendingPm(b));
    const pendingB= billed.filter(isPendingPm);
    const bookingModes = paymentModeTotals(live);
    const salesModes   = membershipSalesTotals(DV.mbrSales);
    const modes        = mergeModeTotals(bookingModes, salesModes);
    const sum = t => Object.values(t).reduce((s, v) => s + v, 0);
    const netRev   = sum(modes), salesRev = sum(salesModes);
    const redeemed = live.filter(b => b.payment_method === 'membership').length;
    const addons   = paid.reduce((s, b) => s + (b.addon_amt || 0), 0) + live.filter(b => isGroupChild(b) && !isPendingPm(b)).reduce((s, b) => s + (b.addon_amt || 0), 0);
    const discounts= live.filter(b => !isPendingPm(b)).reduce((s, b) => s + (b.discount_amt || 0), 0);
    /* GST on the non-cash portion only (computeGstAmt), group-aware */
    const gstTotal = paid.reduce((s, b) => s + computeGstAmt(b, DV.rows), 0);
    const grandTotal = netRev + gstTotal;
    /* Pending amount: for partial-payment bookings only the balance; a group primary includes its guests */
    const pendingAmt = pendingB.reduce((s, b) => {
        const p = parsePaidFromNotes(b.notes);
        const full = bkNet(b, DV.rows);
        return s + (p ? Math.max(0, full - p.amt) : full);
    }, 0);
    const isToday  = DV.date === ymdLocal(new Date());
    const n        = nowMins();
    const busy     = live.filter(b => {
        const effEnd = b.actual_end_min || b.end_min;
        return b.start_min <= n && effEnd > n;
    }).length;
    const total    = DV.branch === 'all' ? LOCATIONS.reduce((s, l) => s + capOf(l.id), 0) : capOf(DV.branch);
    const pmBreak  = modeTotalsSummary(modes) || 'No payments yet';
    /* Compact header chips (far right of the top bar): label + value, details in the tooltip */
    const kCard = (a, b, c) => `<div class="dv-kpi" title="${esc(c)}"><span class="dv-kpi-l">${a}</span> <span class="dv-kpi-v">${b}</span></div>`;
    const revSub = (pendingAmt > 0 ? (money(pendingAmt) + ' pending unpaid · ') : '') +
                   (addons ? 'incl. ' + money(addons) + ' add-ons' : 'paid bookings only') +
                   (salesRev ? ' · incl. ' + money(salesRev) + ' membership sales' : '') +
                   (redeemed ? ' · ' + redeemed + ' membership redemption(s) not counted' : '');
    document.getElementById('dvKpi').innerHTML =
        kCard('Bookings', live.length, (DV.rows.length - live.length) + ' cancelled / no-show') +
        kCard('Net Revenue', money(netRev), revSub) +
        (salesRev ? kCard('Memberships', money(salesRev), (DV.mbrSales || []).length + ' new / renewed package(s) sold on this day: ' + modeTotalsSummary(salesModes)) : '') +
        kCard('Discounts', discounts ? '-' + money(discounts) : '—', discounts ? 'applied today' : 'none today') +
        kCard('Payment Modes', esc(pmBreak), 'rupees collected per mode (full, partial [[PAID]] and split [[SP]] payments + membership sales; membership redemptions excluded)') +
        (GST_PCT > 0 ? kCard('GST', money(grandTotal) + ' <span class="dv-kpi-s">+' + money(gstTotal) + ' GST</span>', 'grand total incl. ' + GST_PCT + '% GST on non-cash') : '') +
        kCard('In session', isToday ? busy + ' / ' + total : '—', isToday ? 'rooms occupied now' : 'not today');
}

/* Membership / GC purchases (New / Renewed with Amount > 0) made on DV.date — added to Net Revenue + Payment Modes.
   v2 only (table from migration 20261205000100); missing table / legacy backend → none. */
async function dvLoadMbrSales() {
    DV.mbrSales = [];
    if (!V2) return;
    try {
        let q = sb.from('membership_sales').select('amount,payment_mode,branch_id,purchase_type').eq('sale_date', DV.date);
        if (DV.branch !== 'all') {
            const bid = await expResolveBranchUuid(DV.branch);
            if (!bid) return;
            q = q.eq('branch_id', bid);
        }
        const { data, error } = await q;
        if (!error) DV.mbrSales = data || [];
    } catch (e) { DV.mbrSales = []; }
}

function dvGrid() {
    dvDrawerClose();                  // re-rendering replaces the columns, so any open inline drawer goes with them
    const live = DV.rows.filter(b => b.status === 'confirmed');
    const hrs = DV.branch === 'all'
        ? { open: Math.min(...LOCATIONS.map(l => openOf(l.id))), close: Math.max(...LOCATIONS.map(l => closeOf(l.id))) }
        : { open: openOf(DV.branch), close: closeOf(DV.branch) };
    const isToday = DV.date === ymdLocal(new Date());
    const n = nowMins();

    if (DV.branch === 'all') {
        const times = [];
        for (let t = hrs.open; t < hrs.close; t += SLOT_STEP) times.push(t);
        const head = LOCATIONS.map(l => `<th class="px-2 py-1.5 font-bold text-brand-900 whitespace-nowrap">${esc(l.shortName || l.name)}</th>`).join('');
        const body = times.map(t => {
            const rowCls = isToday && n >= t && n < t + SLOT_STEP ? 'bg-amber-50' : '';
            return `<tr class="${rowCls}"><td class="px-2 py-1 text-sand-800 whitespace-nowrap border-t border-sand-100">${minsToText(t)}</td>` +
                LOCATIONS.map(l => {
                    const c = live.filter(b => b.loc_id === l.id && b.start_min < t + SLOT_STEP && (b.actual_end_min || b.end_min) > t).length;
                    const k = capOf(l.id);
                    const cls = c === 0 ? 'bg-white text-sand-800' : (c >= k ? 'bg-rose-100 text-rose-900 font-bold' : 'bg-emerald-50 text-emerald-900 font-semibold');
                    return `<td class="px-2 py-1 text-center border-t border-l border-sand-100 ${cls}">${c}/${k}</td>`;
                }).join('') + '</tr>';
        }).join('');
        document.getElementById('dvGrid').innerHTML = `<table class="border-collapse w-full">
            <thead><tr class="bg-sand-100"><th class="px-2 py-1.5 text-left text-sand-800">Time</th>${head}</tr></thead>
            <tbody>${body}</tbody></table>`;
        return;
    } else {
        /* ---- SINGLE-TIMELINE ROOM VIEW: sticky Time column + Unassigned + Room 1..N (2px per minute) ---- */
        const PX = 2;                               // 2px per minute
        const openMin  = hrs.open;
        const closeMin = hrs.close;
        const totalH   = (closeMin - openMin) * PX;
        const k = capOf(DV.branch);
        const today = ymdLocal(new Date());
        const effEnd = x => x.actual_end_min || x.end_min;
        const inSession = x => isToday && x.start_min <= n && effEnd(x) > n;
        const first = x => esc(String(x.name || '').split(' ')[0]);
        /* Feature 3: also show PENDING for bookings with a partial balance still due */
        /* Group CHILD mirrors its PRIMARY (Guest 1 pays for everyone) */
        const isPending = x => {
            if (isGroupChild(x)) { const p = groupPrimaryOf(x, DV.rows); x = p || x; if (!p) return false; }
            const paidTag = parsePaidFromNotes(x.notes);
            return !x.payment_method || x.payment_method === 'pending' || (!!paidTag && Math.max(0, bkNet(x, DV.rows) - paidTag.amt) > 0);
        };
        const stop = 'event.stopPropagation();';

        /* ---- Time column (sticky on the left): one 60px block per 30-min slot ---- */
        let timeCells = '';
        for (let t = openMin; t < closeMin; t += 30) {
            timeCells += `<div style="height:60px;border-bottom:1px solid #E2DDD5;padding:2px 4px;` +
                `box-sizing:border-box;font-size:9px;color:#8A847C;white-space:nowrap;">${minsToText(t)}</div>`;
        }
        /* NOW line: overlay inside time column + a bare bar for each data column */
        const nowLineTop = (isToday && n >= openMin && n < closeMin) ? (n - openMin) * PX : -1;
        const nowOverlay = nowLineTop >= 0
            ? `<div style="position:absolute;top:${nowLineTop}px;left:0;right:0;height:2px;background:#ef4444;z-index:10;pointer-events:none;">` +
              `<span style="position:absolute;right:2px;top:-8px;font-size:9px;color:#ef4444;font-weight:700;">NOW</span></div>`
            : '';
        const nowBar = nowLineTop >= 0
            ? `<div style="position:absolute;top:${nowLineTop}px;left:0;right:0;height:2px;background:#ef4444;z-index:10;pointer-events:none;"></div>`
            : '';
        const timeCol = `<div style="width:76px;flex-shrink:0;position:sticky;left:0;z-index:4;background:#FCFBF8;border-right:1px solid #E2DDD5;">` +
            `<div style="position:relative;">${timeCells}${nowOverlay}</div></div>`;

        /* ---- Sticky header cells ---- */
        /* overlapping Unassigned bookings sit side by side; the column widens so every card keeps its buttons */
        const unLanes = dvLanes(live.filter(x => !x.room_no));
        const unWide = Math.max(1, ...unLanes.map(p => p.lanes));
        const unSize = unWide > 1 ? `flex:${unWide};min-width:${140 * unWide}px;` : '';
        const unHeader = `<div style="flex:1;min-width:140px;${unSize}padding:4px 6px;font-weight:700;font-size:11px;` +
            `color:#92400e;border-right:1px solid #E2DDD5;white-space:nowrap;">Unassigned</div>`;
        const roomHeaders = Array.from({length:k},(_,i) => {
            const busy = live.some(x => x.room_no === i + 1 && inSession(x));
            return `<div style="flex:1;min-width:140px;padding:4px 6px;font-weight:700;font-size:11px;` +
                `color:#2C2A29;border-right:1px solid #E2DDD5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${esc(roomName(DV.branch, i + 1))}">${esc(roomName(DV.branch, i + 1))}` +
                (isToday ? `<div style="font-size:10px;font-weight:600;color:${busy?'#B91C1C':'#3B6E5C'};">${busy?'Busy':'Free'}</div>` : '') + '</div>';
        }).join('');

        /* ---- Booking card builder ----
           Paid cards: progressive gradient — Sage #DCFCE7 = elapsed (above NOW), Pink #FEE2E2 = remaining (below NOW),
           sharp stop at pct = clamp((now − start) / duration × 100, 0, 100). Ended (End Therapy) = full sage.
           Pending payment: Amber #FEF3C7 + PENDING badge.
           Text (sized for a 27" screen): line 1 "Time · Guest · XXm" · line 2 full therapy name · line 3 "Therapist 1 & Therapist 2" · line 4 payment (dvCardPayText).
           Actions: Edit · Billing · End Therapy · No-Show (Edit / Billing open an inline drawer right under the card). */
        const makeBlock = (b, isUn, pos) => {
            const top  = (b.start_min - openMin) * PX;
            const h    = (pos && pos.h) || Math.max(b.duration * 2 - 2, 24);
            const side = pos && pos.lanes > 1
                ? `left:calc(${pos.lane * 100 / pos.lanes}% + 2px);width:calc(${100 / pos.lanes}% - 4px)`
                : 'left:3px;right:3px';
            const ended = !!(b.ended_early_at && b.actual_end_min);
            const pend = isPending(b);
            const pct  = dvProgressPct(b, isToday ? n : (DV.date < today ? 1e9 : -1e9));
            const bg   = ended ? '#DCFCE7' : pend ? '#FEF3C7' : dvProgressBg(pct);
            const brd  = isUn ? '1px dashed #F59E0B' : pend ? '1px solid #F59E0B' : ('1px solid ' + (ended || pct >= 100 ? '#16A34A' : '#DC2626'));
            const grp = parseGroupFromNotes(b.notes);
            const child = !!(grp && grp.role === 'CHILD');
            const badge = (grp ? (child ? '<span class="dv-cgrp" title="Group booking: billed on Guest 1">GROUP · Paid via Guest 1</span>'
                                        : '<span class="dv-cgrp" title="Group booking: this card carries the payment for all guests">GROUP (' + (groupMembers(b, DV.rows).length + 1) + ')</span>') : '') +
                          (pend && !child ? '<span class="dv-cbadge">PENDING</span>' : '');
            const t1 = b.therapist_name ? esc(b.therapist_name) : '';
            const t2 = b.therapist_id_2 ? esc(therapistNameById(b.therapist_id_2)) : '';
            const ther = [t1, t2].filter(Boolean).join(' &amp; ');
            const srv = esc(String(b.service_name || '').replace(/\s*\(\d+ Mins\)\s*/i, ''));
            const btn = (kind, label, title, extra) => `<button type="button" class="dv-cbtn${extra ? ' ' + extra : ''}" title="${title}" ` +
                `onclick="${stop}dvCardAction('${b.id}','${kind}',this)">${label}</button>`;
            const line1 = `<div class="dv-cl1">${minsToText(b.start_min)} · ` +
                `<span class="dv-clink" title="Click to edit name" onclick="${stop}dvGuestNameEdit('${b.id}',this)">${first(b)}</span>` +
                (b.duration ? ` · <span class="dv-cdur">${b.duration}m</span>` : '') + badge + '</div>';
            const wa = ended ? '' : `<button type="button" class="dv-wa" title="WhatsApp the therapist group" aria-label="WhatsApp the therapist group" ` +
                `onclick="${stop}dvCardAction('${b.id}','wa',this)" ondblclick="${stop}">${DV_WA_ICON}</button>`;
            const line2 = `<div class="dv-cl2" title="${srv}">${srv}${ended ? ' · ended ' + minsToText(b.actual_end_min) : ''}</div>`;
            const line3 = `<div class="dv-cl3">${ther || '<span class="dv-cmuted">No therapist</span>'}</div>`;
            const line4 = `<div class="dv-cl4" title="Payment">${esc(dvCardPayText(b))}</div>`;
            const actions = `<div class="dv-cacts">` +
                btn('edit', 'Edit', 'Edit session: therapy, time, duration, room, therapists') +
                btn('billing', 'Billing', 'Payment, split payment, add-on, discount') +
                (ended ? '<span class="dv-cbtn dv-cbtn-done">Ended ✓</span>'
                       : btn('end', 'End Therapy', 'End now: frees the room + therapist(s) immediately', 'dv-cbtn-end')) +
                btn('noshow', 'No-Show', 'Mark as No-Show (click again to confirm)', 'dv-cbtn-ns') + '</div>';
            const body = wa + line1 + (h >= 42 ? line2 : '') + (h >= 58 ? line3 : '') + ((h >= 96 || (h >= 74 && h < 84)) ? line4 : '') + (h >= 84 ? actions : '');
            const common = `position:absolute;top:${top}px;${side};height:${h}px;` +
                `background:${bg};border:${brd};border-radius:6px;color:#2C2A29;` +
                `overflow:hidden;padding:3px 6px;box-sizing:border-box;cursor:pointer;z-index:2;`;
            if (isUn) {
                return `<div data-bid="${b.id}" data-pct="${Math.round(pct)}" style="${common}" ` +
                    `title="Click: assign room \xB7 Dbl-click: edit session" ` +
                    `onclick="dvUnassignedClick('${b.id}',this,event)" ondblclick="dvUnassignedDblClick('${b.id}',event)">` + body + '</div>';
            }
            return `<div data-bid="${b.id}" data-pct="${Math.round(pct)}" style="${common}" ` +
                `title="Click to edit session" onclick="dvCardClick('${b.id}',event)">` + body + '</div>';
        };
        /* ---- Data columns: repeating 30-min gridlines via CSS gradient ---- */
        const dataColStyle = `flex:1;min-width:140px;position:relative;border-right:1px solid #E2DDD5;height:${totalH}px;` +
            `background:repeating-linear-gradient(to bottom,transparent 0px,transparent 59px,#E2DDD5 59px,#E2DDD5 60px);`;
        const unCol    = `<div style="${dataColStyle}${unSize}">${unLanes.map(p => makeBlock(p.b, true, p)).join('')}${nowBar}</div>`;
        const roomCols = Array.from({length:k},(_,i) => {
            const col = live.filter(x => x.room_no === i + 1);
            return `<div style="${dataColStyle}">${col.map(b => makeBlock(b, false, { h: dvEndedHeight(b, col) })).join('')}${nowBar}</div>`;
        }).join('');

        document.getElementById('dvGrid').innerHTML =
            `<div style="font-size:11px;">` +
            /* sticky header row */
            `<div style="display:flex;width:100%;position:sticky;top:0;z-index:5;background:#F1EEE8;border-bottom:1px solid #E2DDD5;">` +
            `<div style="width:76px;flex-shrink:0;position:sticky;left:0;z-index:1;background:#F1EEE8;padding:4px 6px;font-size:10px;color:#6b7280;border-right:1px solid #E2DDD5;">Time</div>` +
            unHeader + roomHeaders + `</div>` +
            /* body */
            `<div style="display:flex;width:100%;height:${totalH}px;">` +
            timeCol + unCol + roomCols + `</div></div>`;
        /* first render of a day/branch: scroll the Room View so the NOW line sits near the top */
        const key = DV.date + '|' + DV.branch;
        const sc = document.getElementById('dvGridScroll');
        if (sc && dvGrid._scrolledKey !== key) {
            dvGrid._scrolledKey = key;
            if (nowLineTop >= 0) sc.scrollTop = Math.max(0, nowLineTop - 150);
        }
    }
}

/* Side-by-side lanes for bookings that overlap in one column. Returns [{ b, lane, lanes }]; lanes = width of the
   overlapping cluster. A card occupies at least 12 minutes (its 24px minimum height). */
function dvLanes(list) {
    const out = [];
    let cluster = [], ends = [], clusterEnd = -Infinity;
    const flush = () => { cluster.forEach(p => p.lanes = ends.length); cluster = []; ends = []; };
    list.slice().sort((x, y) => x.start_min - y.start_min).forEach(b => {
        if (b.start_min >= clusterEnd) flush();
        const end = b.start_min + Math.max(b.duration, 12);
        let lane = ends.findIndex(e => e <= b.start_min);
        if (lane < 0) lane = ends.length;
        ends[lane] = end;
        clusterEnd = Math.max(clusterEnd, end);
        const p = { b, lane, lanes: 1 };
        cluster.push(p); out.push(p);
    });
    flush();
    return out;
}

/* A card ended early shrinks when the next booking in its room starts inside its booked time, so it never covers it. */
function dvEndedHeight(b, col) {
    if (!(b.ended_early_at && b.actual_end_min)) return 0;
    const next = col.filter(x => x.id !== b.id && x.start_min >= b.actual_end_min && x.start_min < b.start_min + b.duration)
        .reduce((m, x) => Math.min(m, x.start_min), Infinity);
    return next === Infinity ? 0 : Math.max((next - b.start_min) * 2 - 2, 24);
}

/* Elapsed share of a session, 0–100 (sharp gradient stop at the NOW line). Ended early → 100. */
function dvProgressPct(b, nowMin) {
    if (b.ended_early_at && b.actual_end_min) return 100;
    const dur = b.duration || ((b.end_min || 0) - (b.start_min || 0)) || 1;
    return Math.max(0, Math.min(100, ((nowMin - b.start_min) / dur) * 100));
}
function dvProgressBg(pct) {
    if (pct <= 0) return '#FEE2E2';
    if (pct >= 100) return '#DCFCE7';
    const p = Math.round(pct * 10) / 10;
    return `linear-gradient(to bottom,#DCFCE7 0%,#DCFCE7 ${p}%,#FEE2E2 ${p}%,#FEE2E2 100%)`;
}

/** Payment line of a Room View card (below the therapist): "Cash - ₹3,500" · split "Cash - ₹2,000 · UPI - ₹1,500" ·
 *  part-paid "UPI - ₹1,500 · Pending ₹2,000" · unpaid "Pending - ₹3,500" · group guest "Group · Paid via Guest 1". Plain text (escape on output). */
function dvCardPayText(b, rows) {
    const g = parseGroupFromNotes(b.notes);
    if (g && g.role === 'CHILD') return 'Group · Paid via Guest 1';
    const pm = b.payment_method || 'pending', net = bkNet(b, rows || DV.rows);
    if (pm === 'membership') return 'Membership';
    const split = parseSplitFromNotes(b.notes), paid = parsePaidFromNotes(b.notes);
    const part = (m, a) => pmShort(m) + ' - ' + money(a);
    if (paid) {
        const out = [];
        if (paid.mode === 'split' && split) {
            const tot = (split[0].amt + split[1].amt) || 1, a1 = Math.round(paid.amt * split[0].amt / tot);
            out.push(part(split[0].mode, a1), part(split[1].mode, paid.amt - a1));
        } else out.push(part(paid.mode === 'split' ? 'cash' : paid.mode, paid.amt));
        const rest = Math.max(0, net - paid.amt);
        if (rest > 0) out.push(pm === 'pending' ? 'Pending ' + money(rest) : part(pm, rest));
        return out.join(' · ');
    }
    if (pm === 'pending') return 'Pending - ' + money(net);
    if (split) return part(split[0].mode, split[0].amt) + ' · ' + part(split[1].mode, split[1].amt);
    return part(pm, net);
}
/* ---- WhatsApp message for the centre's therapist group (staff pick the group and send). No guest name / phone. ---- */
const DV_WA_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
    '<path d="M3 21l1.7-4.9A8.5 8.5 0 1 1 8 19.4z"/><path d="M9 8.5c0 3.5 3 6.5 6.5 6.5l1-1.5-2.3-1.1-.9 1c-1.2-.5-2.2-1.5-2.7-2.7l1-.9L10.5 7.5z"/></svg>';
function dvWaText(b) {
    const loc = LOCATIONS.find(l => l.id === b.loc_id) || {};
    const srv = String(b.service_name || '').replace(/\s*\(\d+ Mins\)\s*/i, '').trim();
    const ther = [b.therapist_name, b.therapist_id_2 ? therapistNameById(b.therapist_id_2) : ''].filter(Boolean).join(' & ');
    return [
        '*New Session — ' + (loc.shortName || loc.name || b.loc_name || '') + '*',
        '• *Room:* ' + (b.room_no ? roomName(b.loc_id, b.room_no) : 'To be assigned'),
        '• *Therapy:* ' + srv + ' (' + b.duration + ' mins)',
        '• *Time:* ' + minsToText(b.start_min) + ' – ' + minsToText(b.end_min),
        '• *Therapist:* ' + (ther || 'To be assigned')
    ].join('\n');
}
function dvWhatsApp(id) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const text = dvWaText(b);
    /* copy first (the new tab takes focus), then open WhatsApp Web inside the same click so it is not pop-up blocked */
    const copied = navigator.clipboard
        ? navigator.clipboard.writeText(text).then(() => true, () => false)
        : Promise.resolve(false);
    window.open('https://web.whatsapp.com/send?text=' + encodeURIComponent(text), '_blank', 'noopener');
    return copied.then(ok => dvToast(ok ? 'Message copied. Pick the therapist group in WhatsApp and send.'
                                       : 'Pick the therapist group in WhatsApp and send.'));
}

/* Room View card actions. Everything stays inside the Room View: Edit / Billing open an inline drawer under the card. */
function dvCardAction(id, kind, el) {
    dvCloseRoomPicker();
    if (kind === 'edit')    return dvEditOpen(id);
    if (kind === 'billing') return dvBillingToggle(id);
    if (kind === 'end')     return dvEndTherapy(id);
    if (kind === 'wa')      return dvWhatsApp(id);
    if (kind === 'room')    return dvOpenRoomPicker(id, el);
    if (kind === 'noshow')  return dvArmThen(el, 'Confirm No-Show?', () => dvMark(id, 'noshow'));
    if (kind === 'cancel')  return dvArmThen(el, 'Confirm Cancel?', () => dvMark(id, 'cancelled'));
}
/* Click on a room card → toggle its inline Edit Session drawer. */
function dvCardClick(id, e) {
    if (e && e.stopPropagation) e.stopPropagation();
    dvCloseRoomPicker();
    return dvEditOpen(id);
}
/* Inline two-step confirm on a button (never window.confirm): the 1st click arms it for 4 s, the 2nd click runs fn. */
function dvArmThen(btn, label, fn) {
    if (!btn || btn.dataset.armed === '1') {
        if (btn) { clearTimeout(btn._armT); btn.dataset.armed = ''; }
        return fn();
    }
    btn.dataset.armed = '1'; btn._orig = btn.innerHTML; btn.innerHTML = label; btn.classList.add('dv-cbtn-armed');
    btn._armT = setTimeout(() => { btn.dataset.armed = ''; btn.innerHTML = btn._orig; btn.classList.remove('dv-cbtn-armed'); }, 4000);
}
/* Mount ONE floating popover on document.body (position:fixed, z-index 9999) next to anchorEl, so nothing in the
   grid changes size or moves. Closes on outside click / Escape (dvCloseRoomPicker). */
function dvMountFloat(html, anchorEl, cls, estH) {
    dvCloseRoomPicker();
    const picker = document.createElement('div');
    picker.className = cls + ' bg-white border border-sand-200 rounded-xl shadow-lg py-1 min-w-max text-left';
    const rect = anchorEl && anchorEl.getBoundingClientRect ? anchorEl.getBoundingClientRect() : { left: 0, top: 0, bottom: 0 };
    const vw = window.innerWidth || 1200, vh = window.innerHeight || 800;
    const left = Math.max(4, Math.min(rect.left, vw - 240));
    const top  = (rect.bottom + estH > vh) ? Math.max(4, rect.top - estH) : rect.bottom + 2;
    picker.style.cssText = 'position:fixed;z-index:9999;left:' + Math.round(left) + 'px;top:' + Math.round(top) + 'px';
    picker.innerHTML = html;
    document.body.appendChild(picker);
    dvRoomPickerEl = picker;
    setTimeout(() => {
        if (dvRoomPickerEl !== picker) return;
        dvRoomPickerOutside = e => { if (!picker.contains(e.target)) dvCloseRoomPicker(); };
        dvRoomPickerKey = e => { if (e.key === 'Escape') dvCloseRoomPicker(); };
        document.addEventListener('click', dvRoomPickerOutside);
        document.addEventListener('keydown', dvRoomPickerKey);
    }, 10);
    return picker;
}


/* Single-click on Unassigned block: 220ms timer → open room picker.
   Double-click cancels timer and jumps to booking row instead. */
function dvUnassignedClick(id, el, e) {
    e.stopPropagation();
    clearTimeout(_dvClickTimers[id]);
    _dvClickTimers[id] = setTimeout(() => { dvOpenRoomPicker(id, el); }, 220);
}
function dvUnassignedDblClick(id, e) {
    e.stopPropagation();
    clearTimeout(_dvClickTimers[id]);
    dvEditOpen(id);
}

/* Click on Unassigned block → FLOATING room picker mounted on document.body (position:fixed), so nothing in the
   grid changes size or moves. Closes on outside click / Escape / after choosing a room. */
function dvOpenRoomPicker(id, anchorEl) {
    dvCloseRoomPicker();
    if (dvRoomSaving) return dvToast('Still saving the last room…');
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const k = capOf(b.loc_id);
    const bEnd = b.actual_end_min || b.end_min;
    const opts = Array.from({ length: k }, (_, i) => {
        const r = i + 1;
        /* zero buffer: a session ended with ■ End (actual_end_min) releases its room immediately */
        const clash = DV.rows.find(x => x.id !== b.id && x.loc_id === b.loc_id && x.status === 'confirmed'
            && x.room_no === r && x.start_min < bEnd && (x.actual_end_min || x.end_min) > b.start_min);
        const label = roomName(b.loc_id, r) + (b.room_no === r ? ' — Current' : clash ? ' — Busy ' + minsToText(clash.start_min) + '–' + minsToText(clash.actual_end_min || clash.end_min) : ' — Free');
        const dis = (clash || b.room_no === r) ? ' opacity-40 cursor-not-allowed' : ' hover:bg-amber-200 cursor-pointer';
        return `<div class="px-3 py-1.5 text-xs font-semibold${dis}" ${(clash || b.room_no === r) ? '' : `onclick="dvAssignRoomFromGrid('${b.id}',${r},this.closest('.dv-room-picker'))"`}>${esc(label)}</div>`;
    }).join('');
    /* position:fixed;z-index:9999 popover on document.body (see dvMountFloat) */
    return dvMountFloat(`<div class="px-3 py-1 text-[10px] font-bold text-amber-800 uppercase tracking-wide border-b border-amber-100">Assign Room — ${esc(b.name)}</div>` +
        opts + `<div class="px-3 py-1.5 text-xs text-sand-800 hover:bg-sand-100 cursor-pointer border-t border-sand-100 mt-1" onclick="dvCloseRoomPicker()">Cancel</div>`,
        anchorEl, 'dv-room-picker', 34 + k * 30);
}
function dvCloseRoomPicker() {
    if (dvRoomPickerEl) { dvRoomPickerEl.remove(); dvRoomPickerEl = null; }
    if (dvRoomPickerOutside) { document.removeEventListener('click', dvRoomPickerOutside); dvRoomPickerOutside = null; }
    if (dvRoomPickerKey) { document.removeEventListener('keydown', dvRoomPickerKey); dvRoomPickerKey = null; }
}
let dvRoomSaving = false;   // one room assignment at a time: a 2nd click while saving does nothing
async function dvAssignRoomFromGrid(id, room, pickerEl) {
    if (dvRoomSaving) return;
    dvRoomSaving = true;
    dvCloseRoomPicker();
    if (pickerEl) pickerEl.remove();
    try {
        const { data, error } = await sb.rpc('assign_room', { p_booking_id: id, p_room: room });
        if (error) alert('Could not assign: ' + error.message);
        else if (data === 'busy') alert('That room is already in use during this session.');
        else if (data !== 'ok') alert('Not assigned: ' + data);
        await dvLoad();
    } finally { dvRoomSaving = false; }
}


/* Ledger row click → scroll the Room View to that booking's card and flash it (the ledger itself is read-only). */
function dvJumpToBooking(id) {
    const card = document.querySelector('#dvGrid [data-bid="' + id + '"]');
    if (!card) return;
    if (card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    card.classList.add('bk-highlight');
    setTimeout(() => card.classList.remove('bk-highlight'), 2200);
}

/* ============================================================
   READ-ONLY DAILY LEDGER — dvList()
   8 columns: Time · Guest Name · Number · Therapy · Room · Therapist · Payment · Payment Mode.
   No inputs / selects / edit controls: every change is made from the Room View card (Edit / Billing drawers).
   ============================================================ */
function dvList() {
    const wrap = document.getElementById('dvList');
    if (!DV.rows.length) {
        wrap.innerHTML = '<div class="bg-white border border-sand-200 rounded-xl p-6 text-center text-sand-800 text-sm">No bookings for this day.</div>';
        return;
    }
    const pmName = m => ({ cash: 'Cash', upi: 'UPI', upi2: 'UPI 2', card: 'Card', membership: 'Membership', split: 'Split', pending: 'Pending' })[m] || esc(String(m || ''));
    const small = (txt, cls) => '<div class="text-[10px] ' + (cls || 'text-sand-800') + '">' + txt + '</div>';
    const rows = DV.rows.map(b => {
        const dead     = b.status !== 'confirmed';
        const pm       = b.payment_method || 'pending';
        const grp      = parseGroupFromNotes(b.notes);
        const child    = !!(grp && grp.role === 'CHILD');
        const net      = bkNet(b, DV.rows);                 // group PRIMARY = whole group · CHILD = ₹0
        const gst      = computeGstAmt(b, DV.rows);
        const grand    = net + gst;
        const ended    = b.ended_early_at && b.actual_end_min;
        const split    = parseSplitFromNotes(b.notes);
        const paid     = parsePaidFromNotes(b.notes);
        const balance  = paid ? Math.max(0, net - paid.amt) : 0;
        const th2      = therapistNameById(b.therapist_id_2);
        let payCell, modeCell;
        if (child) {
            const prim = groupPrimaryOf(b, DV.rows);
            payCell  = '<div class="font-semibold">' + money(0) + '</div>' + small('Paid via Guest 1' + (prim ? ' (' + esc(prim.name) + ')' : ''), 'text-violet-800');
            modeCell = '<span class="text-violet-800 font-semibold">Group</span>' + small(prim && prim.payment_method && prim.payment_method !== 'pending' ? 'settled on Guest 1' : 'billed on Guest 1');
        } else if (paid && balance > 0) {
            payCell  = '<div class="font-semibold">Paid ' + money(paid.amt) + '</div>' + small(money(balance) + ' Pending', 'font-bold text-rose-700');
            modeCell = pmName(paid.mode) + small('partial · balance pending', 'text-amber-800');
        } else if (pm === 'pending') {
            payCell  = '<div class="font-bold text-amber-800">' + money(grand) + ' Pending</div>';
            modeCell = '<span class="text-amber-800 font-semibold">Pending</span>';
        } else {
            payCell  = '<div class="font-semibold">' + money(grand) + '</div>' + (gst > 0 ? small('incl. GST ' + money(gst)) : '');
            modeCell = split
                ? 'Split' + small(esc(pmShort(split[0].mode) + ' ' + money(split[0].amt) + ' + ' + pmShort(split[1].mode) + ' ' + money(split[1].amt)), 'text-violet-800')
                : pmName(pm);
        }
        const therCell = b.therapist_name
            ? esc(b.therapist_name) + (th2 ? ' &amp; ' + esc(th2) : '')
            : (th2 ? '2nd: ' + esc(th2) : '<span class="text-sand-500">—</span>');
        const extras = [b.addon_text ? '+' + money(b.addon_amt) + ' ' + esc(b.addon_text) : '', b.discount_text ? '−' + money(b.discount_amt) + ' ' + esc(b.discount_text) : ''].filter(Boolean).join(' · ');
        const timeCell = '<div class="font-bold">' + minsToText(b.start_min) + '</div>'
            + small('–' + minsToText(ended ? b.actual_end_min : b.end_min) + (ended ? ' (ended early)' : ''))
            + (dead ? '<span class="inline-block text-[9px] px-1 rounded font-semibold ' + (b.status === 'noshow' ? 'bg-amber-100 text-amber-800' : 'bg-rose-100 text-rose-800') + '">' + esc(b.status) + '</span>' : '');
        return '<tr id="bk-' + b.id + '" class="bk-row border-b border-sand-100 cursor-pointer' + (dead ? ' opacity-60' : '') + '" onclick="dvJumpToBooking(\'' + b.id + '\')" title="Show in Room View">'
            + '<td class="px-3 py-2 align-top whitespace-nowrap">' + timeCell + '</td>'
            + '<td class="px-3 py-2 align-top font-semibold">' + esc(b.name) + (b.client_code ? small('ID ' + esc(b.client_code)) : '')
            + (grp && !child ? small('GROUP (' + (groupMembers(b, DV.rows).length + 1) + ') · pays for all guests', 'text-violet-800 font-semibold') : '') + '</td>'
            + '<td class="px-3 py-2 align-top whitespace-nowrap">' + esc(b.phone || '') + '</td>'
            + '<td class="px-3 py-2 align-top">' + esc(String(b.service_name || '').replace(/\s*\(\d+ Mins\)\s*/i, '')) + small(b.duration + ' min' + (extras ? ' · ' + extras : '')) + '</td>'
            + '<td class="px-3 py-2 align-top whitespace-nowrap">' + (b.room_no ? esc(roomName(b.loc_id, b.room_no)) : '<span class="text-amber-700">Unassigned</span>') + '</td>'
            + '<td class="px-3 py-2 align-top">' + therCell + '</td>'
            + '<td class="px-3 py-2 align-top whitespace-nowrap">' + payCell + '</td>'
            + '<td class="px-3 py-2 align-top">' + modeCell + '</td>'
            + '</tr>';
    }).join('');
    const cols = ['Time', 'Guest Name', 'Number', 'Therapy', 'Room', 'Therapist', 'Payment', 'Payment Mode'];
    wrap.innerHTML =
        '<div class="bg-white border border-sand-200 rounded-xl overflow-x-auto">'
        + '<table class="w-full border-collapse text-xs" style="min-width:760px;">'
        + '<thead><tr class="bg-sand-100 border-b-2 border-sand-200 text-left text-[10px] uppercase tracking-wide text-sand-700">'
        + cols.map(c => '<th class="px-3 py-2">' + c + '</th>').join('')
        + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
}

/* ---- FEATURE 2: Inline guest name edit ---- */
function dvGuestNameEdit(id, spanEl) {
    if (spanEl.tagName === 'INPUT') return;
    const currentName = DV.rows.find(r => r.id === id)?.name || '';
    const inp = document.createElement('input');
    inp.type = 'text'; inp.value = currentName;
    inp.className = 'border-b-2 border-brand-500 outline-none text-xs font-semibold text-brand-900 w-32 bg-transparent';
    inp.title = 'Enter to save · Escape to cancel';
    inp.onclick = e => e.stopPropagation();                    // typing in a card must not open the Edit drawer
    const cell = spanEl.closest('td') || spanEl.parentNode;     // table cell, or the line inside a Room View card
    spanEl.style.display = 'none';
    cell.insertBefore(inp, spanEl);
    inp.focus(); inp.select();
    let saved = false;
    const done = async (save) => {
        if (saved) return; saved = true;
        if (save) {
            const newName = inp.value.trim();
            if (newName.length >= 2 && newName !== currentName) { await dvGuestNameSave(id, newName); return; }
        }
        inp.remove(); spanEl.style.display = '';
    };
    inp.addEventListener('blur', () => done(true));
    inp.addEventListener('keydown', e => {
        if (e.key === 'Enter')  { e.preventDefault(); done(true); }
        if (e.key === 'Escape') { e.preventDefault(); saved = true; inp.remove(); spanEl.style.display = ''; }
    });
}
async function dvGuestNameSave(id, newName) {
    const err = await persistGuestName(id, newName);
    if (err) { alert('Could not save name: ' + err); return; }
    const b = DV.rows.find(r => r.id === id);
    if (b) b.name = newName;
    dvList(); dvGrid();
}


/* No-Show / Cancel: one click from an armed button (dvArmThen) — no window.confirm(). Staff may UPDATE bookings.status. */
async function dvMark(id, status) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const { error } = await sb.from('bookings').update({ status }).eq('id', id);
    if (error) { dvToast('Could not save: ' + error.message, 'err'); return; }
    dvDrawerClose();
    dvToast(b.name + ' · ' + minsToText(b.start_min) + ' marked ' + (status === 'noshow' ? 'No-Show' : status) + '.');
    dvLoad();
}

function dvCsv() {
    /* FIX #4: added split_payment column; FIX #1: therapist_2 always from TH.roster */
    const cols = ['ref','date','start','end','loc_name','service_name','duration','price',
                  'addon_text','addon_amt','discount_text','discount_amt','payment_method','split_payment','net_total',
                  'gst_amt','grand_total','client_code',
                  'room_no','therapist_name','therapist_2','therapist_requested','name','phone','status','source','created_by','notes'];
    const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const body = DV.rows.map(r => {
        const nt = (r.price || 0) + (r.addon_amt || 0) - (r.discount_amt || 0);
        /* FIX #5: use computeGstAmt for GST column too */
        const gst = computeGstAmt(r);
        const gt = nt + gst;
        const splitData = parseSplitFromNotes(r.notes);
        const splitLabel = splitData
            ? pmShort(splitData[0].mode) + ' ' + splitData[0].amt + ' + ' + pmShort(splitData[1].mode) + ' ' + splitData[1].amt
            : '';
        return cols.map(c =>
            q(c === 'start'         ? minsToText(r.start_min)
            : c === 'end'           ? minsToText(r.actual_end_min || r.end_min)
            : c === 'net_total'     ? nt
            : c === 'gst_amt'       ? gst
            : c === 'grand_total'   ? gt
            : c === 'split_payment' ? splitLabel
            : c === 'therapist_2'   ? therapistNameById(r.therapist_id_2)
            : c === 'notes'         ? stripSplitNote(r.notes)
            : r[c])).join(',');
    }).join('\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([cols.join(',') + '\n' + body], { type: 'text/csv;charset=utf-8;' }));
    link.download = CFG.brand.csvFilePrefix + DV.branch + '_' + DV.date + '.csv';
    document.body.appendChild(link); link.click(); link.remove();
}


/* ============================================================
   13. ROOMS + SESSION CHANGES (staff console)
   ============================================================ */
/** Only an owner / manager may type their own minutes or amount. Front desk picks standard menu options.
 *  (The database enforces the same rule, so hiding the fields is a convenience, not the protection.) */
const dvCanCustom = () => !V2 || MP.canEdit;


/* ============================================================
   14. INLINE DRAWER under a Room View card (Edit Session / Billing)
   ONE drawer at a time, mounted inside the card's column right below the card, so it scrolls with the timeline and the
   bottom ledger never has to open. Re-rendering the Room View (dvGrid) closes it.
   ============================================================ */
let dvDrawerEl = null, dvDrawerKey = '';
const dvEditMenus = {};             // booking id → [{ code, name, opts: [{ dur, price, uuid }] }]

function dvDrawerClose() {
    if (dvDrawerEl && dvDrawerEl.remove) dvDrawerEl.remove();
    dvDrawerEl = null; dvDrawerKey = '';
}
function dvDrawerOpen(id, kind, html) {
    dvDrawerClose();
    const card = document.querySelector('#dvGrid [data-bid="' + id + '"]');
    const host = (card && card.parentNode) || document.getElementById('dvGrid');
    const d = document.createElement('div');
    d.className = 'dv-drawer dv-drawer-' + kind + ' no-print';
    d.dataset.id = id;
    if (card) d.style.cssText = 'position:absolute;z-index:9;left:3px;top:' + (card.offsetTop + card.offsetHeight + 3) + 'px;' +
        'width:' + Math.max(card.offsetWidth || 0, 480) + 'px;';
    d.innerHTML = html;
    host.appendChild(d);
    dvDrawerEl = d; dvDrawerKey = id + '|' + kind;
    if (card && d.getBoundingClientRect) {
        /* keep the drawer inside the visible Room View when the card sits in a right-hand column */
        const sc = document.getElementById('dvGridScroll');
        if (sc && sc.getBoundingClientRect) {
            const over = d.getBoundingClientRect().right - sc.getBoundingClientRect().right + 10;
            if (over > 0) d.style.left = (3 - over) + 'px';
        }
        if (d.scrollIntoView) d.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    return d;
}
function dvDrawerHead(b, title) {
    return `<div class="dv-dr-head"><span>${title} — ${esc(b.name)} · ${minsToText(b.start_min)}</span>` +
        `<button type="button" class="dv-dr-x" title="Close" onclick="dvDrawerClose()">✕</button></div>`;
}

/* Therapy menu for the drawer with service_options UUIDs (needed by reschedule_booking). Falls back to the page menu
   (no UUIDs → only the duration can change, via adjust_session) when the live menu cannot be read. */
async function dvEditMenu(b) {
    const local = menuFor(b.loc_id).map(s => ({ code: s.id, name: s.name,
        opts: (s.options || []).map(o => ({ dur: o.duration, price: o.price, uuid: '' })) }));
    let list = local;
    try {
        const { data: br } = await sb.from('branches').select('menu_id').eq('code', b.loc_id).maybeSingle();
        if (br && br.menu_id) {
            const { data: svcs } = await sb.from('services')
                .select('id, code, name, service_options(id, duration_min, price, active)')
                .eq('menu_id', br.menu_id).eq('active', true).order('name', { ascending: true });
            const live = (svcs || []).map(s => ({ code: s.code, name: s.name,
                opts: (s.service_options || []).filter(o => o.active).sort((a, x) => a.duration_min - x.duration_min)
                    .map(o => ({ dur: o.duration_min, price: o.price, uuid: o.id })) })).filter(s => s.opts.length);
            if (live.length) list = live;
        }
    } catch (e) { /* keep the page menu */ }
    list = list.map(s => ({ ...s, opts: s.opts.slice() }));
    let cur = list.find(s => s.code === b.service_id);
    if (!cur) { cur = { code: b.service_id, name: String(b.service_name || '').replace(/\s*\(\d+ Mins\)\s*/i, ''), opts: [] }; list.unshift(cur); }
    if (!cur.opts.some(o => o.dur === b.duration)) cur.opts.unshift({ dur: b.duration, price: b.price, uuid: '', current: true });
    return list;
}
function dvEditDurOpts(id, code, wantDur) {
    const s = (dvEditMenus[id] || []).find(x => x.code === code);
    const opts = s ? s.opts : [];
    let pick = opts.findIndex(o => o.dur === wantDur); if (pick < 0) pick = 0;
    return opts.map((o, i) => `<option value="${o.dur}|${o.price}|${o.uuid}"${i === pick ? ' selected' : ''}>${o.dur} min · ${money(o.price)}${o.current ? ' (current)' : ''}</option>`).join('') +
        (dvCanCustom() ? '<option value="custom">Custom minutes / amount…</option>' : '');
}
function dvEditSrvChange(id) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const sel = document.getElementById('es-dur-' + id);
    if (sel) sel.innerHTML = dvEditDurOpts(id, document.getElementById('es-srv-' + id).value, b.duration);
    dvEditPreview(id);
}
/* Selected duration/price: a menu option "dur|price|uuid", or the custom pair (owner / manager only). */
function dvEditDur(id, b) {
    const v = String((document.getElementById('es-dur-' + id) || {}).value || '');
    if (v === 'custom') return { dur: Math.round(Number(document.getElementById('es-cdur-' + id).value)), price: Math.round(Number(document.getElementById('es-cprice-' + id).value)), uuid: '', custom: true };
    if (!v) return { dur: b.duration, price: Number(b.price) || 0, uuid: '' };
    const [d, p, u] = v.split('|');
    return { dur: Number(d), price: Number(p), uuid: u || '' };
}
function dvEditPreview(id) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const sel = document.getElementById('es-dur-' + id);
    const crow = document.getElementById('es-custom-' + id);
    if (crow) crow.classList[sel && sel.value === 'custom' ? 'remove' : 'add']('hidden');
    const tv = (document.getElementById('es-time-' + id) || {}).value;
    const start = tv ? textToMins(tv) : b.start_min;
    const { dur } = dvEditDur(id, b);
    const el = document.getElementById('es-end-' + id);
    if (el) el.innerText = (start === null || !dur) ? '' : 'Ends ' + minsToText(start + dur) + ' (0-min buffer)';
}

/* Edit Session drawer: Therapy · Start time · Duration · Room · Therapist 1 · Therapist 2 → Save Changes / Close. */
async function dvEditOpen(id) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    if (dvDrawerKey === id + '|edit') return dvDrawerClose();
    const d = dvDrawerOpen(id, 'edit', dvDrawerHead(b, 'Edit Session') + '<div class="dv-dr-body text-sand-800">Loading…</div>');
    const [menu, cands] = await Promise.all([dvEditMenu(b), thCandidates(b.loc_id, b.date, b.start_min, b.duration, b.id)]);
    if (dvDrawerEl !== d) return;                       // closed or replaced while loading
    dvEditMenus[id] = menu;
    const ended = !!(b.ended_early_at && b.actual_end_min);
    const lbl = t => `<span class="dv-dr-lbl">${t}</span>`;
    /* rooms: zero buffer — a session ended early (actual_end_min) no longer blocks its room */
    const k = capOf(b.loc_id), bEnd = b.actual_end_min || b.end_min;
    const roomOpts = '<option value="">Unassigned</option>' + Array.from({ length: k }, (_, i) => {
        const r = i + 1;
        const clash = DV.rows.find(x => x.id !== b.id && x.loc_id === b.loc_id && x.status === 'confirmed' && x.room_no === r
            && x.start_min < bEnd && (x.actual_end_min || x.end_min) > b.start_min);
        return `<option value="${r}"${b.room_no === r ? ' selected' : ''}>${esc(roomName(b.loc_id, r))}${clash ? ' — busy ' + minsToText(clash.start_min) + '–' + minsToText(clash.actual_end_min || clash.end_min) : ''}</option>`;
    }).join('');
    /* therapist 1: everyone on today's roster, busy / not-arrived ones disabled (the current one always selectable) */
    const t1Known = cands.some(c => c.id === b.therapist_id);
    const th1Opts = '<option value="">— No therapist —</option>' +
        (b.therapist_id && !t1Known ? `<option value="${b.therapist_id}" selected>${esc(b.therapist_name || therapistNameById(b.therapist_id))}</option>` : '') +
        cands.map(c => `<option value="${c.id}"${c.id === b.therapist_id ? ' selected' : ''}${c.ok || c.id === b.therapist_id ? '' : ' disabled'}>` +
            esc(c.name) + (c.ok ? ' (' + c.done + ' done)' : ' — ' + esc(c.why)) + '</option>').join('');
    /* therapist 2: type-to-search over arrived + free therapists (never the primary; the current 2nd stays listed) */
    TH.pick2[id] = cands.filter(c => c.id !== b.therapist_id && (c.ok || c.id === b.therapist_id_2));
    const cur2 = b.therapist_id_2 ? therapistNameById(b.therapist_id_2) : '';
    const srvOpts = menu.map(s => `<option value="${esc(s.code)}"${s.code === b.service_id ? ' selected' : ''}>${esc(s.name)}</option>`).join('');
    const hhmm = pad2(Math.floor(b.start_min / 60)) + ':' + pad2(b.start_min % 60);
    const act = (kind, label, cls) => `<button type="button" class="dv-cbtn ${cls || ''}" onclick="dvCardAction('${id}','${kind}',this)">${label}</button>`;
    d.innerHTML = dvDrawerHead(b, 'Edit Session') +
        `<div class="dv-dr-body"><div class="dv-dr-grid">
            <label class="dv-dr-wide">${lbl('Therapy')}<select id="es-srv-${id}" onchange="dvEditSrvChange('${id}')">${srvOpts}</select></label>
            <label>${lbl('Start time')}<input id="es-time-${id}" type="time" step="300" value="${hhmm}" oninput="dvEditPreview('${id}')"></label>
            <label>${lbl('Duration')}<select id="es-dur-${id}" onchange="dvEditPreview('${id}')">${dvEditDurOpts(id, b.service_id, b.duration)}</select></label>
            <div id="es-custom-${id}" class="dv-dr-wide dv-dr-row hidden">
                <input id="es-cdur-${id}" type="number" min="${DUR_MIN}" max="${DUR_MAX}" step="5" value="${b.duration}" oninput="dvEditPreview('${id}')" style="width:90px"> min
                <input id="es-cprice-${id}" type="number" min="0" max="100000" step="1" value="${b.price}" style="width:110px"> ${esc(CFG.locale.currencySymbol)}
            </div>
            <div id="es-end-${id}" class="dv-dr-wide dv-dr-note"></div>
            <label class="dv-dr-wide">${lbl('Room')}<select id="es-room-${id}">${roomOpts}</select></label>
            <label>${lbl('Therapist 1')}<select id="es-th1-${id}">${th1Opts}</select></label>
            <label>${lbl('Therapist 2 (type to search)')}<input id="es-th2-${id}" type="text" list="es-th2-dl-${id}" value="${esc(cur2)}" autocomplete="off" placeholder="Type a name, or leave blank"
                onkeydown="if(event.key==='Enter'){event.preventDefault();dvEditSave('${id}',null)}">
                <datalist id="es-th2-dl-${id}">${TH.pick2[id].map(c => `<option value="${esc(c.name)}"></option>`).join('')}</datalist></label>
        </div>
        <div id="es-msg-${id}" class="dv-dr-msg"></div>
        <div class="dv-dr-foot">
            <button type="button" class="dv-dr-save" onclick="dvEditSave('${id}',this)">Save Changes</button>
            <button type="button" class="dv-dr-close" onclick="dvDrawerClose()">Close</button>
            <span style="flex:1"></span>
            ${act('billing', 'Billing')}${ended ? '' : act('wa', 'WhatsApp') + act('end', 'End Therapy', 'dv-cbtn-end')}${act('noshow', 'No-Show', 'dv-cbtn-ns')}${act('cancel', 'Cancel booking', 'dv-cbtn-end')}
        </div></div>`;
    dvEditPreview(id);
    return d;
}

/* Save the Edit Session drawer. Order: therapy / start time (reschedule_booking) or duration (adjust_session) first,
   then room (assign_room), then Therapist 1 / 2 (assign_therapist). Problems are shown inside the drawer — no popups. */
async function dvEditSave(id, btn) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const val = k => { const el = document.getElementById('es-' + k + '-' + id); return el ? String(el.value == null ? '' : el.value) : ''; };
    const msgEl = document.getElementById('es-msg-' + id);
    const say = (m, ok) => { if (msgEl) { msgEl.innerText = m; msgEl.className = 'dv-dr-msg ' + (ok ? 'dv-dr-ok' : 'dv-dr-err'); } };
    const srv   = val('srv') || b.service_id;
    const sel   = dvEditDur(id, b);
    const tv    = val('time');
    const start = tv ? textToMins(tv) : b.start_min;
    if (start === null) return say('Enter a valid start time.');
    if (!sel.dur || sel.dur < DUR_MIN || sel.dur > DUR_MAX) return say('Pick a duration between ' + DUR_MIN + ' and ' + DUR_MAX + ' minutes.');
    if (isNaN(sel.price) || sel.price < 0) return say('Enter a valid amount.');
    const roomV = val('room'); const room = roomV === '' ? null : Number(roomV);
    const th1 = val('th1') || null;
    const r2 = resolveTherapistByName(val('th2'), TH.pick2[id] || []);
    if (r2.err) return say(r2.err);
    const th2 = r2.empty ? null : r2.id;
    if (th1 && th2 && th1 === th2) return say('Therapist 1 and Therapist 2 must be different people.');

    const moveIt = srv !== b.service_id || start !== b.start_min;
    const durIt  = !moveIt && (sel.dur !== b.duration || (sel.custom && sel.price !== b.price));
    if (moveIt && !sel.uuid) return say('Pick a duration from the menu list to change the therapy or start time.');
    const steps = [];
    if (moveIt) steps.push(() => dvApplyReschedule(id, sel.uuid, b.date, start));
    else if (durIt) steps.push(() => dvApplyDuration(id, sel.dur, sel.price));
    if (room !== (b.room_no || null)) steps.push(async () => {
        const { data, error } = await sb.rpc('assign_room', { p_booking_id: id, p_room: room });
        if (error) return { err: 'Could not assign the room: ' + error.message };
        if (data === 'busy') return { err: roomName(b.loc_id, room) + ' is already in use during this session.' };
        return data === 'ok' ? {} : { err: 'Room not assigned: ' + data };
    });
    const ther = (slot, tid, label) => async () => {
        const { data, error } = await sb.rpc('assign_therapist', { p_booking_id: id, p_therapist_id: tid, p_slot: slot });
        if (error) return { err: 'Could not assign ' + label + ': ' + error.message };
        return data === 'ok' ? {} : { err: label + ' not assigned — ' + thReason(data) + '.' };
    };
    /* moving the current 2nd therapist into slot 1: clear slot 2 first so one person is never in both */
    const clear2First = th1 && th1 !== (b.therapist_id || null) && th1 === b.therapist_id_2;
    if (clear2First) steps.push(ther('secondary', null, 'Therapist 2'));
    if (th1 !== (b.therapist_id || null)) steps.push(ther('primary', th1, 'Therapist 1'));
    if (th2 !== (clear2First ? null : (b.therapist_id_2 || null))) steps.push(ther('secondary', th2, 'Therapist 2'));
    if (!steps.length) { dvDrawerClose(); dvToast('Nothing changed.'); return; }

    if (btn) { btn.disabled = true; btn.innerText = 'Saving…'; }
    let done = 0; const infos = [];
    for (const step of steps) {
        const r = (await step()) || {};
        if (r.info) infos.push(r.info);
        if (r.err) {
            if (btn) { btn.disabled = false; btn.innerText = 'Save Changes'; }
            if (done || r.changed) { dvToast(r.err, 'err'); await dvLoad(); }   // part of it was saved: show the fresh state
            else say(r.err);
            return;
        }
        done++;
    }
    dvDrawerClose();
    dvToast(infos.length ? infos.join(' ') : 'Saved — ' + b.name + ' · ' + minsToText(start) + '.');
    await dvLoad();                                     // reloads bookings → roster (thLoad) → cards, KPIs and ledger
}

/* Change duration (adjust_session). Returns { err } or { info } — the caller shows it. */
async function dvApplyDuration(id, dur, price) {
    const b = DV.rows.find(r => r.id === id); if (!b) return { err: 'That booking no longer exists.' };
    dur = Math.round(Number(dur)); price = Math.round(Number(price));
    if (!dur || dur < DUR_MIN || dur > DUR_MAX) return { err: 'Enter a duration between ' + DUR_MIN + ' and ' + DUR_MAX + ' minutes.' };
    if (isNaN(price) || price < 0)              return { err: 'Enter a valid amount.' };
    /* Shared upgrade/partial-payment logic (also used by the therapy / time change) */
    const up = applyUpgradeBalanceMeta(b, price);
    const { data, error } = await sb.rpc('adjust_session', { p_booking_id: id, p_duration: dur, p_price: price });
    if (error) return { err: 'Could not save: ' + bookingDbErrorText(error) };
    const msg = {
        no_change: 'Nothing changed.',
        past_close: 'That would run past closing time (' + minsToText(closeOf(b.loc_id)) + ').',
        therapist_busy: 'The therapist has another booking in that extra time. Change the therapist first, then extend.',
        room_busy: 'This room is booked by another guest in that extra time. Pick another room first, then extend.',
        centre_full: 'The ' + CFG.labels.branchWord + ' is fully booked during the extra time.',
        busy: 'The therapist or room is busy in that extra time.',
        not_confirmed: 'Only confirmed bookings can be changed.',
        not_allowed: 'Only an owner or manager can set a custom time or amount. Pick a menu option instead.',
        bad_input: 'Check the minutes and amount.',
        no_booking: 'That booking no longer exists, or is not yours to change.'
    }[data];
    if (msg) return { err: msg };
    if (data !== 'ok') return { err: 'Unexpected result: ' + data };
    /* Upgrade above what was already paid: keep [[PAID:amt:mode]] and flag the balance as pending */
    if (up.isUpgrade) {
        const pErr = await persistUpgradeBalance(id, up);
        return pErr ? { err: 'Session changed, but the balance could not be recorded: ' + pErr, changed: true } : { info: up.message };
    }
    return {};
}

/* Change therapy and/or start time (reschedule_booking, re-prices from the chosen service option). Returns { err } or { info }. */
async function dvApplyReschedule(id, soId, dateVal, start) {
    const b = DV.rows.find(r => r.id === id); if (!b) return { err: 'That booking no longer exists.' };
    if (start === null || start === undefined) return { err: 'Enter a valid start time.' };
    if (!soId) return { err: 'Please select a valid therapy option.' };
    const { data, error } = await sb.rpc('reschedule_booking', {
        p_booking_id: id, p_service_option_id: soId, p_date: dateVal, p_start_min: start
    });
    if (error) return { err: 'Could not save: ' + bookingDbErrorText(error) };
    const rsMsg = { no_change: 'Nothing changed.', not_confirmed: 'Only confirmed bookings can be rescheduled.',
        invalid: 'That treatment is not on this branch\'s menu.', closed: 'That time is outside the branch opening hours.',
        therapist_busy: 'The primary therapist has another booking at that time.',
        th2_busy: 'The 2nd therapist has another booking at that time.',
        room_busy: 'The room is busy at the new time.',
        centre_full: 'The ' + CFG.labels.branchWord + ' is fully booked at the new time.',
        no_booking: 'Booking not found or not yours to change.' }[data];
    if (rsMsg) return { err: rsMsg };
    if (data !== 'ok') return { err: 'Unexpected result: ' + data };
    /* The database re-prices the booking from the new treatment: read the new price back and, if it is higher than
       what the guest already paid, track the balance exactly like a duration change. */
    const { data: fresh } = await sb.from('bookings').select('price').eq('id', id).maybeSingle();
    if (fresh && typeof fresh.price === 'number') {
        const up = applyUpgradeBalanceMeta(b, fresh.price);
        if (up.isUpgrade) {
            const pErr = await persistUpgradeBalance(id, up);
            return pErr ? { err: 'Booking changed, but the balance could not be recorded: ' + pErr, changed: true } : { info: up.message };
        }
    }
    return {};
}

/* ============================================================
   18. END THERAPY  (end_therapy RPC — frees room/therapist, keeps revenue)
   ============================================================ */
async function dvEndTherapy(id) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    if (b.ended_early_at && b.actual_end_min) return;
    /* Zero buffer, zero popups: turn the card full sage and free the room + therapist(s) locally right away,
       then persist with end_therapy (server sets the same actual_end_min) and reload. */
    const prev = { ended_early_at: b.ended_early_at || null, actual_end_min: b.actual_end_min || null };
    const isToday = DV.date === ymdLocal(new Date());
    b.ended_early_at = new Date().toISOString();
    b.actual_end_min = isToday ? Math.max(b.start_min + 1, Math.min(nowMins(), b.end_min)) : b.end_min;
    TH.bookings = DV.rows.filter(r => r.status === 'confirmed' && (r.therapist_id || r.therapist_id_2));
    dvGrid(); thRenderGrid(); dvKpi();
    const { data, error } = await sb.rpc('end_therapy', { p_booking_id: id });
    const msg = error ? 'Could not end therapy: ' + error.message
        : { not_found: 'Booking not found.', forbidden: 'No permission.',
            not_confirmed: 'Only confirmed bookings can be ended.' }[data];
    if (msg) {
        Object.assign(b, prev);
        dvGrid(); thRenderGrid(); dvKpi();
        dvToast(msg, 'err');
        return;
    }
    dvLoad();
}

/* Non-blocking status message (replaces alert/confirm for one-click actions). */
function dvToast(msg, kind) {
    let el = document.getElementById('dvToast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'dvToast';
        document.body.appendChild(el);
    }
    el.className = 'no-print';
    el.style.cssText = 'position:fixed;z-index:9999;right:16px;bottom:16px;max-width:420px;padding:8px 12px;border-radius:10px;font-size:12px;font-weight:600;' +
        (kind === 'err' ? 'background:#FEE2E2;border:1px solid #DC2626;color:#7F1D1D;' : 'background:#DCFCE7;border:1px solid #16A34A;color:#14532D;');
    el.innerText = msg;
    clearTimeout(dvToast._t);
    dvToast._t = setTimeout(() => { if (el.remove) el.remove(); }, 4500);
}
