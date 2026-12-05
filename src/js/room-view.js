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
    };
    thInit();

    document.addEventListener('keydown', e => {
        if (e.shiftKey && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); dvGate(); }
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
    document.getElementById('dvGrid').innerHTML = '<div class="p-6 text-sand-800">Loading…</div>';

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
    await thLoad();
    dvKpi(); dvGrid(); dvList(); expLoad();
}

function dvKpi() {
    const live    = DV.rows.filter(b => b.status === 'confirmed');
    /* FIX #3: NET REVENUE only counts bookings with a confirmed payment mode.
       Bookings with 'pending' (or no payment) are excluded from revenue totals.
       Feature 3: Bookings with [[PAID:amt:mode]] tags count the already-collected
       partial amount towards revenue even though payment_method is 'pending'. */
    const paid    = live.filter(b => b.payment_method && b.payment_method !== 'pending');
    const pendingB= live.filter(b => !b.payment_method || b.payment_method === 'pending');
    /* For partial-payment bookings: count the already-paid portion in revenue */
    const partialRevenue = pendingB.reduce((s, b) => {
        const p = parsePaidFromNotes(b.notes);
        return s + (p ? p.amt : 0);
    }, 0);
    const addons   = paid.reduce((s, b) => s + (b.addon_amt    || 0), 0);
    const discounts= paid.reduce((s, b) => s + (b.discount_amt || 0), 0);
    const gross    = paid.reduce((s, b) => s + (b.price || 0) + (b.addon_amt || 0), 0);
    const netRev   = gross - discounts + partialRevenue;
    /* FIX #5: use computeGstAmt so GST is computed on non-cash portion only */
    const gstTotal = paid.reduce((s, b) => s + computeGstAmt(b), 0);
    const grandTotal = netRev + gstTotal;
    /* Pending amount: for partial-payment bookings show only the balance, not full price */
    const pendingAmt = pendingB.reduce((s, b) => {
        const p = parsePaidFromNotes(b.notes);
        const full = Math.max(0, (b.price || 0) + (b.addon_amt || 0) - (b.discount_amt || 0));
        return s + (p ? Math.max(0, full - p.amt) : full);
    }, 0);
    const isToday  = DV.date === ymdLocal(new Date());
    const n        = nowMins();
    const busy     = live.filter(b => {
        const effEnd = b.actual_end_min || b.end_min;
        return b.start_min <= n && effEnd > n;
    }).length;
    const total    = DV.branch === 'all' ? LOCATIONS.reduce((s, l) => s + capOf(l.id), 0) : capOf(DV.branch);
    const pmBreak  = paymentModeSummary(live) || 'No payments yet';
    /* Compact header chips (far right of the top bar): label + value, details in the tooltip */
    const kCard = (a, b, c) => `<div class="dv-kpi" title="${esc(c)}"><span class="dv-kpi-l">${a}</span> <span class="dv-kpi-v">${b}</span></div>`;
    const revSub = (pendingAmt > 0 ? (money(pendingAmt) + ' pending unpaid · ') : '') +
                   (addons ? 'incl. ' + money(addons) + ' add-ons' : 'paid bookings only');
    document.getElementById('dvKpi').innerHTML =
        kCard('Bookings', live.length, (DV.rows.length - live.length) + ' cancelled / no-show') +
        kCard('Net Revenue', money(netRev), revSub) +
        kCard('Discounts', discounts ? '-' + money(discounts) : '—', discounts ? 'applied today' : 'none today') +
        kCard('Payment Modes', esc(pmBreak), 'rupees collected per mode (full, partial [[PAID]] and split [[SP]] payments)') +
        (GST_PCT > 0 ? kCard('GST', money(grandTotal) + ' <span class="dv-kpi-s">+' + money(gstTotal) + ' GST</span>', 'grand total incl. ' + GST_PCT + '% GST on non-cash') : '') +
        kCard('In session', isToday ? busy + ' / ' + total : '—', isToday ? 'rooms occupied now' : 'not today');
}


function dvGrid() {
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
                    const c = live.filter(b => b.loc_id === l.id && b.start_min < t + SLOT_STEP && b.end_min > t).length;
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
        const isPending = x => !x.payment_method || x.payment_method === 'pending'
            || (parsePaidFromNotes(x.notes) && Math.max(0, (x.price||0)+(x.addon_amt||0)-(x.discount_amt||0) - parsePaidFromNotes(x.notes).amt) > 0);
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
        const unHeader = `<div style="flex:1;min-width:140px;padding:4px 6px;font-weight:700;font-size:11px;` +
            `color:#92400e;border-right:1px solid #E2DDD5;white-space:nowrap;">Unassigned</div>`;
        const roomHeaders = Array.from({length:k},(_,i) => {
            const busy = live.some(x => x.room_no === i + 1 && inSession(x));
            return `<div style="flex:1;min-width:140px;padding:4px 6px;font-weight:700;font-size:11px;` +
                `color:#2C2A29;border-right:1px solid #E2DDD5;white-space:nowrap;">Room ${i+1}` +
                (isToday ? `<div style="font-size:10px;font-weight:600;color:${busy?'#B91C1C':'#3B6E5C'};">${busy?'Busy':'Free'}</div>` : '') + '</div>';
        }).join('');

        /* ---- Booking card builder ----
           Paid cards: progressive gradient — Sage #DCFCE7 = elapsed (above NOW), Pink #FEE2E2 = remaining (below NOW),
           sharp stop at pct = clamp((now − start) / duration × 100, 0, 100). Ended (■ End) = full sage.
           Pending payment: Amber #FEF3C7 + PENDING badge. */
        const makeBlock = (b, isUn) => {
            const top  = (b.start_min - openMin) * PX;
            const h    = Math.max(b.duration * 2 - 2, 24);
            const ended = !!(b.ended_early_at && b.actual_end_min);
            const pend = isPending(b);
            const pct  = dvProgressPct(b, isToday ? n : (DV.date < today ? 1e9 : -1e9));
            const bg   = ended ? '#DCFCE7' : pend ? '#FEF3C7' : dvProgressBg(pct);
            const brd  = isUn ? '1px dashed #F59E0B' : pend ? '1px solid #F59E0B' : ('1px solid ' + (ended || pct >= 100 ? '#16A34A' : '#DC2626'));
            const dur  = b.duration ? b.duration + 'm' : '';
            const badge = pend
                ? '<span style="font-size:8px;background:#FDE68A;color:#78350F;border-radius:3px;padding:0 2px;margin-left:2px;font-weight:700;">PENDING</span>'
                : '';
            const t1 = b.therapist_name ? esc(b.therapist_name) : '';
            const t2 = b.therapist_id_2 ? esc(therapistNameById(b.therapist_id_2)) : '';
            const btn = (kind, label, title, extra) => `<button type="button" class="dv-cbtn${extra ? ' ' + extra : ''}" title="${title}" ` +
                `onclick="${stop}dvCardAction('${b.id}','${kind}',this)">${label}</button>`;
            const therLine = `<div style="font-size:8px;line-height:1.3;">` +
                `<span class="dv-clink" title="Assign / change 1st therapist" onclick="${stop}dvCardAction('${b.id}','th1',this)">${t1 || '👤 assign'}</span>` +
                ` <span class="dv-clink" style="color:#6B21A8;" title="Assign / change / remove 2nd therapist" onclick="${stop}dvCardAction('${b.id}','th2',this)">${t2 ? '+ ' + t2 : '+2nd'}</span></div>`;
            const actions = `<div style="display:flex;flex-wrap:wrap;gap:2px;margin-top:2px;">` +
                btn('room', b.room_no ? 'R' + b.room_no : '🚪 Room', 'Assign / move room') +
                btn('billing', '💳', 'Billing') +
                (ended ? '' : btn('end', '■ End', 'End now — frees room + therapist(s) immediately', 'dv-cbtn-end')) + '</div>';
            const head = `<div style="display:flex;align-items:flex-start;gap:2px;">` +
                `<div style="flex:1;min-width:0;font-size:9px;font-weight:700;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${minsToText(b.start_min)} ` +
                `<span class="dv-clink" title="Click to edit name" onclick="${stop}dvGuestNameEdit('${b.id}',this)">${first(b)}</span>` +
                (dur?`<span style="font-size:8px;opacity:0.7;margin-left:2px;">${esc(dur)}</span>`:'') + badge + '</div>' +
                `<button type="button" class="dv-cbtn" title="More: duration, reschedule, no-show, cancel" onclick="${stop}dvCardMenu('${b.id}',this)">⋯</button></div>`;
            const body = head +
                (h>34?`<div style="font-size:8px;line-height:1.2;white-space:nowrap;overflow:hidden;">${esc(String(b.service_name||'').replace(/\s*\(\d+ Mins\)\s*/i,'').slice(0,24))}${ended?' · ended '+minsToText(b.actual_end_min):''}</div>`:'') +
                (h>48?therLine:'') + (h>=76?actions:'');
            const common = `position:absolute;top:${top}px;left:3px;right:3px;height:${h}px;` +
                `background:${bg};border:${brd};border-radius:5px;color:#2C2A29;` +
                `overflow:hidden;padding:2px 3px;box-sizing:border-box;cursor:pointer;z-index:2;`;
            if (isUn) {
                return `<div data-bid="${b.id}" data-pct="${Math.round(pct)}" style="${common}" ` +
                    `title="Click: assign room \xB7 Dbl-click: open booking" ` +
                    `onclick="dvUnassignedClick('${b.id}',this,event)" ondblclick="dvUnassignedDblClick('${b.id}',event)">` + body + '</div>';
            }
            return `<div data-bid="${b.id}" data-pct="${Math.round(pct)}" style="${common}" ` +
                `title="Click to open billing" onclick="dvJumpToBooking('${b.id}')">` + body + '</div>';
        };

        /* ---- Data columns: repeating 30-min gridlines via CSS gradient ---- */
        const dataColStyle = `flex:1;min-width:140px;position:relative;border-right:1px solid #E2DDD5;height:${totalH}px;` +
            `background:repeating-linear-gradient(to bottom,transparent 0px,transparent 59px,#E2DDD5 59px,#E2DDD5 60px);`;
        const unCol    = `<div style="${dataColStyle}">${live.filter(x=>!x.room_no).map(b=>makeBlock(b,true)).join('')}${nowBar}</div>`;
        const roomCols = Array.from({length:k},(_,i) =>
            `<div style="${dataColStyle}">${live.filter(x=>x.room_no===i+1).map(b=>makeBlock(b,false)).join('')}${nowBar}</div>`
        ).join('');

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

/* Inline card actions in the Room View. Panel-based actions (billing, duration, reschedule, 2nd therapist) open
   the booking's row in the Table View and render their panel there. */
function dvCardAction(id, kind, el) {
    dvCloseRoomPicker();
    if (kind === 'room')   return dvOpenRoomPicker(id, el);
    if (kind === 'end')    return dvEndTherapy(id);
    if (kind === 'th1')    return dvAssign(id);
    if (kind === 'noshow') return dvMark(id, 'noshow');
    if (kind === 'cancel') return dvMark(id, 'cancelled');
    dvTableShow(true);
    const row = document.getElementById('bk-' + id);
    if (row && row.scrollIntoView) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const actBtn = document.getElementById('bkact-' + id);
    if (kind === 'billing') return dvBillingToggle(id, actBtn);
    if (kind === 'dur')     return dvDurToggle(id, actBtn);
    if (kind === 'resched') return dvRescheduleToggle(id, actBtn);
    if (kind === 'th2')     return dvAssign2(id);
}
/* ⋯ menu on a Room View card: floating popover (same mount/close logic as the room picker). */
function dvCardMenu(id, anchorEl) {
    dvCloseRoomPicker();
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const ended = !!(b.ended_early_at && b.actual_end_min);
    const it = (kind, label, cls) => `<div class="px-3 py-1.5 text-xs font-semibold hover:bg-sand-100 cursor-pointer ${cls || ''}" ` +
        `onclick="dvCardAction('${b.id}','${kind}',this)">${label}</div>`;
    const html = `<div class="px-3 py-1 text-[10px] font-bold uppercase tracking-wide border-b border-sand-100" style="color:#3B6E5C">${esc(b.name)} · ${minsToText(b.start_min)}</div>` +
        it('room', '🚪 Room…') + it('th1', '👤 1st therapist') + it('th2', '👥 2nd therapist') + it('billing', '💳 Billing') +
        (ended ? '' : it('end', '■ End now', 'text-rose-800')) +
        (FEATURES.adjustSession ? it('dur', '⏱ Duration') : '') + it('resched', '📅 Reschedule') +
        it('noshow', '🚫 No-Show', 'text-amber-800') + it('cancel', '✖ Cancel', 'text-rose-800') +
        `<div class="px-3 py-1.5 text-xs text-sand-800 hover:bg-sand-100 cursor-pointer border-t border-sand-100 mt-1" onclick="dvCloseRoomPicker()">Close</div>`;
    return dvMountFloat(html, anchorEl, 'dv-card-menu', 300);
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
    dvJumpToBooking(id);
}

/* Click on Unassigned block → FLOATING room picker mounted on document.body (position:fixed), so nothing in the
   grid changes size or moves. Closes on outside click / Escape / after choosing a room. */
function dvOpenRoomPicker(id, anchorEl) {
    dvCloseRoomPicker();
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const k = capOf(b.loc_id);
    const bEnd = b.actual_end_min || b.end_min;
    const opts = Array.from({ length: k }, (_, i) => {
        const r = i + 1;
        /* zero buffer: a session ended with ■ End (actual_end_min) releases its room immediately */
        const clash = DV.rows.find(x => x.id !== b.id && x.loc_id === b.loc_id && x.status === 'confirmed'
            && x.room_no === r && x.start_min < bEnd && (x.actual_end_min || x.end_min) > b.start_min);
        const label = 'Room ' + r + (b.room_no === r ? ' — Current' : clash ? ' — Busy ' + minsToText(clash.start_min) + '–' + minsToText(clash.actual_end_min || clash.end_min) : ' — Free');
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
async function dvAssignRoomFromGrid(id, room, pickerEl) {
    dvCloseRoomPicker();
    if (pickerEl) pickerEl.remove();
    const { data, error } = await sb.rpc('assign_room', { p_booking_id: id, p_room: room });
    if (error) alert('Could not assign: ' + error.message);
    else if (data === 'busy') alert('That room is already in use during this session.');
    else if (data !== 'ok') alert('Not assigned: ' + data);
    dvLoad();
}

/* FIX #2: Click on assigned room block → jump to booking row + open billing section */
function dvJumpToBooking(id) {
    dvTableShow(true);
    const rowEl = document.getElementById('bk-' + id);
    if (!rowEl) return;
    rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    rowEl.classList.add('bk-highlight');
    setTimeout(() => rowEl.classList.remove('bk-highlight'), 2200);
    /* Open billing panel: for table rows the panel lives just after the row */
    const billingBtn = rowEl.querySelector('[data-billing-toggle]');
    if (billingBtn) {
        const panelId = 'billing-panel-' + id;
        if (!document.getElementById(panelId)) billingBtn.click();
    }
}

/* ============================================================
   EXCEL-STYLE COMPACT BOOKING TABLE — dvList()
   Each booking = 1 scannable row. id="bk-{id}" on <tr> so
   dvJumpToBooking(id) can scroll & highlight the row.
   Secondary actions grouped in a ⋯ More dropdown per row.
   ============================================================ */
function dvList() {
    const wrap = document.getElementById('dvList');
    if (!DV.rows.length) {
        wrap.innerHTML = '<div class="bg-white border border-sand-200 rounded-xl p-6 text-center text-sand-800 text-sm">No bookings for this day.</div>';
        return;
    }
    const pmCls = { cash: 'bg-teal-100 text-teal-800', upi: 'bg-cyan-100 text-cyan-800',
                    upi2: 'bg-cyan-200 text-cyan-900', card: 'bg-sky-100 text-sky-800',
                    membership: 'bg-indigo-100 text-indigo-800', pending: 'bg-amber-100 text-amber-900' };
    const rows = DV.rows.map(b => {
        const dead       = b.status !== 'confirmed';
        const pm         = b.payment_method || 'pending';
        const netTotal   = (b.price || 0) + (b.addon_amt || 0) - (b.discount_amt || 0);
        const gstAmt     = computeGstAmt(b);
        const grandTotal = netTotal + gstAmt;
        const endedEarly = b.ended_early_at && b.actual_end_min;
        const effEnd     = endedEarly ? b.actual_end_min : b.end_min;
        const th2name    = therapistNameById(b.therapist_id_2);
        const splitData  = parseSplitFromNotes(b.notes);
        const paidInfo   = parsePaidFromNotes(b.notes);
        const balance    = paidInfo ? Math.max(0, netTotal - paidInfo.amt) : 0;
        const hasBalance = paidInfo && balance > 0;
        const statusCls  = b.status === 'cancelled' ? 'bg-rose-100 text-rose-800'
                         : b.status === 'noshow'    ? 'bg-amber-100 text-amber-800'
                                                    : 'bg-emerald-100 text-emerald-800';
        /* Amount & Payment cell (Feature 3: partial payment) */
        let amtCell;
        if (hasBalance) {
            amtCell = '<div class="font-semibold">' + money(grandTotal) + '</div>' +
                      '<div class="text-[10px] text-teal-800">Paid ' + money(paidInfo.amt) + '</div>' +
                      '<div class="text-[10px] font-bold text-rose-700">' + money(balance) + ' Pending</div>';
        } else if (splitData) {
            amtCell = '<div class="font-semibold">' + money(grandTotal) + '</div>' +
                      '<div class="text-[10px] px-1 rounded bg-violet-100 text-violet-900 inline-block">' +
                      esc(pmShort(splitData[0].mode) + ' ' + money(splitData[0].amt) + ' + ' + pmShort(splitData[1].mode) + ' ' + money(splitData[1].amt)) + '</div>';
        } else {
            amtCell = '<div class="font-semibold">' + money(grandTotal) + '</div>' +
                      (gstAmt > 0 ? '<div class="text-[10px] text-sand-800">+GST ' + money(gstAmt) + '</div>' : '') +
                      '<div><span class="text-[10px] px-1 rounded ' + (pmCls[pm] || 'bg-sand-100 text-sand-800') + '">' +
                      esc(pm.charAt(0).toUpperCase() + pm.slice(1)) + '</span>' +
                      (pm === 'pending' ? ' <span class="text-[10px] font-bold text-rose-700">PENDING</span>' : '') + '</div>';
        }
        const roomCell = FEATURES.roomAssign ? dvRoomSelect(b) : (b.room_no ? 'Room ' + b.room_no : '<span class="text-amber-700">—</span>');
        const changeNote = b.orig_service_name ? 'Changed: ' + b.orig_service_name
                         : b.orig_duration ? 'Changed: ' + b.orig_duration + 'min' : '';
        const mI = [
            dead ? '' : '<a href="tel:' + CFG.locale.dialCode + esc(b.phone) + '" class="block px-3 py-1.5 hover:bg-sand-100">📞 Call</a>',
            dead ? '' : '<a href="https://wa.me/' + CFG.locale.countryCode + esc(b.phone) + '" target="_blank" class="block px-3 py-1.5 hover:bg-sand-100 text-emerald-800">💬 WhatsApp</a>',
            dead ? '' : '<button onclick="dvAssign(\'' + b.id + '\')" class="block w-full text-left px-3 py-1.5 hover:bg-sand-100 text-indigo-800">' + (b.therapist_name ? '🔄 Change Therapist' : '👤 Assign') + '</button>',
            dead ? '' : '<button onclick="dvAssign2(\'' + b.id + '\')" class="block w-full text-left px-3 py-1.5 hover:bg-sand-100 text-purple-800">' + (b.therapist_id_2 ? '🔄 Change 2nd' : '➕ 2nd Therapist') + '</button>',
            (dead || !FEATURES.adjustSession) ? '' : '<button onclick="dvDurToggle(\'' + b.id + '\', document.getElementById(\'bkact-' + b.id + '\'))" class="block w-full text-left px-3 py-1.5 hover:bg-sand-100 text-violet-800">⏱ Change Duration</button>',
            dead ? '' : '<button onclick="dvRescheduleToggle(\'' + b.id + '\', document.getElementById(\'bkact-' + b.id + '\'))" class="block w-full text-left px-3 py-1.5 hover:bg-sand-100 text-orange-800">📅 Change Therapy / Time</button>',
            dead ? '' : '<button onclick="dvMark(\'' + b.id + '\',\'noshow\')" class="block w-full text-left px-3 py-1.5 hover:bg-sand-100 text-amber-800">🚫 No-show</button>',
        ].filter(Boolean).join('');
        const moreDd = mI ? (
            '<div class="relative inline-block">'
            + '<button onclick="dvMoreToggle(\'' + b.id + '\')" title="More" class="px-2 py-1 bg-sand-100 rounded text-[11px] font-bold hover:bg-sand-200">⋯</button>'
            + '<div id="more-menu-' + b.id + '" class="hidden absolute right-0 top-full mt-1 z-30 bg-white border border-sand-200 rounded-xl shadow-lg min-w-max text-xs py-1">' + mI + '</div></div>'
        ) : '';
        const billingBtn = dead ? '' :
            '<button data-billing-toggle id="bkact-' + b.id + '" onclick="dvBillingToggle(\'' + b.id + '\', this)" class="px-2 py-1 bg-teal-100 text-teal-800 rounded text-[11px] font-semibold hover:bg-teal-200">'
            + (hasBalance ? '💳 Pay ' + money(balance) : '💳 Billing') + '</button>';
        const endBtn = (dead || endedEarly) ? '' :
            '<button onclick="dvEndTherapy(\'' + b.id + '\')" class="px-2 py-1 bg-rose-100 text-rose-800 rounded text-[11px] font-semibold hover:bg-rose-200">■ End</button>';
        const therCell = (b.therapist_name || b.therapist_id_2)
            ? (b.therapist_name
                ? esc(b.therapist_name) + (th2name ? '<br><span class="text-[10px] text-purple-700 cursor-pointer hover:underline" title="Click to change / remove the 2nd therapist" onclick="dvAssign2(\'' + b.id + '\')">+' + esc(th2name) + '</span>' : '')
                : '<span class="text-[10px] text-purple-700 cursor-pointer hover:underline" title="Click to change / remove the 2nd therapist" onclick="dvAssign2(\'' + b.id + '\')">2nd: ' + esc(th2name) + '</span>')
              + (b.therapist_requested ? '<br><span class="text-[9px] text-purple-500">★ req</span>' : '')
            : '<span class="text-amber-700 text-[10px]">unassigned</span>';
        const clientCell =
            '<span class="dv-name-view font-semibold text-brand-900 cursor-pointer hover:underline hover:text-brand-600 group" '
            + 'onclick="dvGuestNameEdit(\'' + b.id + '\', this)" title="Click to edit">'
            + esc(b.name) + '<span class="text-[10px] opacity-0 group-hover:opacity-60 ml-0.5">✏</span></span>'
            + '<div class="text-[10px] text-sand-800">' + esc(b.phone) + '</div>'
            + (b.client_code ? '<div class="text-[10px] text-brand-500">ID: ' + esc(b.client_code) + '</div>' : '');
        const srvShort = esc(String(b.service_name || '').replace(/\s*\(\d+ Mins\)\s*/i, ''));
        const therapyCell = '<div class="font-semibold">' + srvShort + '</div>'
            + '<div class="text-[10px] text-sand-800">' + b.duration + ' min'
            + (b.addon_text ? ' +' + money(b.addon_amt) : '') + (b.discount_text ? ' -' + money(b.discount_amt) : '') + '</div>'
            + (changeNote ? '<div class="text-[9px] text-amber-700" title="' + esc(changeNote) + '">⚡ changed</div>' : '')
            + (b.source && b.source !== 'phone' ? '<div class="text-[9px] text-sand-500">' + esc(b.source) + '</div>' : '');
        const timeCell = '<div class="font-bold">' + minsToText(b.start_min) + '</div>'
            + '<div class="text-[10px] text-sand-800">–' + minsToText(effEnd) + (endedEarly ? ' <span class="text-rose-600">(early)</span>' : '') + '</div>'
            + '<div class="text-[9px] font-mono text-sand-500">' + esc(b.ref || b.id.slice(0,8)) + '</div>'
            + '<span class="inline-block text-[9px] px-1 rounded ' + statusCls + ' font-semibold">' + esc(b.status) + '</span>';
        const rCls = dead ? 'opacity-60' : '';
        return (
            '<tr id="bk-' + b.id + '" class="bk-row border-b border-sand-100 hover:bg-brand-50 transition-colors ' + rCls + '">'
            + '<td class="px-3 py-2 align-top whitespace-nowrap">' + timeCell + '</td>'
            + '<td class="px-3 py-2 align-top">' + clientCell + '</td>'
            + '<td class="px-3 py-2 align-top">' + therapyCell + '</td>'
            + '<td class="px-3 py-2 align-top whitespace-nowrap">' + roomCell + '</td>'
            + '<td class="px-3 py-2 align-top">' + therCell + '</td>'
            + '<td class="px-3 py-2 align-top whitespace-nowrap">' + amtCell + '</td>'
            + '<td class="px-3 py-2 align-top no-print"><div class="flex items-center gap-1">' + billingBtn + endBtn + moreDd + '</div></td>'
            + '</tr><tr id="bk-panels-' + b.id + '" class="' + rCls + '"><td colspan="7" class="px-3 pb-1 pt-0"></td></tr>'
        );
    }).join('');
    wrap.innerHTML =
        '<div class="bg-white border border-sand-200 rounded-xl overflow-x-auto">'
        + '<table class="w-full border-collapse text-xs" style="min-width:700px;">'
        + '<thead><tr class="bg-sand-100 border-b-2 border-sand-200 text-left text-[10px] uppercase tracking-wide text-sand-700">'
        + '<th class="px-3 py-2">Time &amp; ID</th><th class="px-3 py-2">Client &amp; Phone</th>'
        + '<th class="px-3 py-2">Therapy &amp; Mins</th><th class="px-3 py-2">Room</th>'
        + '<th class="px-3 py-2">Therapist(s)</th><th class="px-3 py-2">Amount &amp; Payment</th>'
        + '<th class="px-3 py-2 no-print">Actions</th>'
        + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
}

/* Toggle ⋯ More dropdown */
function dvMoreToggle(id) {
    const menu = document.getElementById('more-menu-' + id);
    if (!menu) return;
    const isOpen = !menu.classList.contains('hidden');
    document.querySelectorAll('[id^="more-menu-"]').forEach(m => m.classList.add('hidden'));
    if (!isOpen) {
        menu.classList.remove('hidden');
        setTimeout(() => document.addEventListener('click', function _c(e) {
            if (!menu.contains(e.target)) { menu.classList.add('hidden'); document.removeEventListener('click', _c); }
        }), 10);
    }
}

/* ---- FEATURE 2: Inline guest name edit ---- */
function dvGuestNameEdit(id, spanEl) {
    if (spanEl.tagName === 'INPUT') return;
    const currentName = DV.rows.find(r => r.id === id)?.name || '';
    const inp = document.createElement('input');
    inp.type = 'text'; inp.value = currentName;
    inp.className = 'border-b-2 border-brand-500 outline-none text-xs font-semibold text-brand-900 w-32 bg-transparent';
    inp.title = 'Enter to save · Escape to cancel';
    const cell = spanEl.closest('td');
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


async function dvMark(id, status) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    if (!confirm('Mark ' + b.name + ' at ' + minsToText(b.start_min) + ' as ' + status + '?')) return;
    const { error } = await sb.from('bookings').update({ status }).eq('id', id);
    if (error) { alert('Could not save: ' + error.message); return; }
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
   14. ROOMS + CHANGE DURATION  (staff console; switched on per client with features.roomAssign / adjustSession)
   ============================================================ */
/** Room picker for one booking. Rooms already in use by another confirmed booking in that time are greyed out. */
function dvRoomSelect(b) {
    const k = capOf(b.loc_id);
    const opts = Array.from({ length: k }, (_, i) => {
        const r = i + 1;
        const clash = DV.rows.find(x => x.id !== b.id && x.loc_id === b.loc_id && x.status === 'confirmed'
            && x.room_no === r && x.start_min < b.end_min && x.end_min > b.start_min);
        return `<option value="${r}"${b.room_no === r ? ' selected' : ''}${clash ? ' disabled' : ''}>Room ${r}${clash ? ' (busy ' + minsToText(clash.start_min) + '–' + minsToText(clash.end_min) + ')' : ''}</option>`;
    }).join('');
    return `<select onchange="dvAssignRoom('${b.id}', this.value)" class="px-2 py-1 border border-sand-200 rounded-lg text-[11px] font-semibold ${b.room_no ? 'bg-sand-100' : 'bg-amber-100'}">
        <option value=""${b.room_no ? '' : ' selected'}>${b.room_no ? 'Unassign room' : 'Assign room…'}</option>${opts}</select>`;
}

async function dvAssignRoom(id, val) {
    const room = val === '' ? null : Number(val);
    const { data, error } = await sb.rpc('assign_room', { p_booking_id: id, p_room: room });
    if (error) alert('Could not assign: ' + error.message);
    else if (data === 'busy') alert('That room is already in use during this session.');
    else if (data !== 'ok') alert('Not assigned: ' + data);
    dvLoad();
}

/** Only an owner / manager may type their own minutes or amount. Front desk picks standard menu options.
 *  (The database enforces the same rule, so hiding the fields is a convenience, not the protection.) */
const dvCanCustom = () => !V2 || MP.canEdit;

function dvDurToggle(id, btn) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    /* In the Excel table layout, panels inject into the bk-panels-{id} <td> */
    const panelTd = document.querySelector('#bk-panels-' + id + ' td');
    const open = panelTd ? panelTd.querySelector('.dur-panel') : null;
    if (open) { const same = open.dataset.id === id; open.remove(); if (same) return; }

    const srv = menuFor(b.loc_id).find(s => s.id === b.service_id);
    const chips = (srv ? srv.options : []).map(o =>
        `<button type="button" onclick="dvDurPick('${id}', ${o.duration}, ${o.price})" class="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white border border-violet-300 text-violet-800">${o.duration} min · ${money(o.price)}</button>`
    ).join('');
    const custom = dvCanCustom();
    const panelHtml = `<div class="dur-panel p-2.5 bg-sand-50 border border-sand-200 rounded-lg space-y-2" data-id="${id}">
            <div class="text-[11px] text-sand-800">Now: <strong>${b.duration} min · ${money(b.price)}</strong>. ${custom ? 'Tap a menu option, or type your own minutes and amount.' : 'Tap a menu option below. Only an owner or manager can type a custom time or amount.'}</div>
            <div class="flex flex-wrap gap-1.5">${chips || '<span class="text-[11px] text-sand-800">This treatment is not on the current menu.</span>'}</div>
            <div class="flex flex-wrap items-center gap-2 text-xs">
                <input id="dd-${id}" type="number" min="${DUR_MIN}" max="${DUR_MAX}" step="5" value="${b.duration}" ${custom ? '' : 'readonly'} class="w-20 p-2 border border-sand-200 rounded-lg ${custom ? '' : 'bg-sand-100'}"> min
                <input id="dp-${id}" type="number" min="0" max="100000" step="1" value="${b.price}" ${custom ? '' : 'readonly'} class="w-28 p-2 border border-sand-200 rounded-lg ${custom ? '' : 'bg-sand-100'}"> ${esc(CFG.locale.currencySymbol)}
                <button onclick="dvDurSave('${id}')" class="px-3 py-1.5 bg-violet-700 text-white rounded-lg font-bold">Save change</button>
            </div>
        </div>`;
    if (panelTd) {
        panelTd.innerHTML = panelHtml;
    } else {
        /* Fallback: insert after the btn's closest <tr> */
        const tr = btn ? btn.closest('tr') : null;
        if (tr) tr.insertAdjacentHTML('afterend', '<tr><td colspan="7" class="px-3 pb-1 pt-0">' + panelHtml + '</td></tr>');
    }
}

function dvDurPick(id, dur, price) {
    document.getElementById('dd-' + id).value = dur;
    document.getElementById('dp-' + id).value = price;
}


async function dvDurSave(id) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const dur   = Math.round(Number(document.getElementById('dd-' + id).value));
    const price = Math.round(Number(document.getElementById('dp-' + id).value));
    if (!dur || dur < DUR_MIN || dur > DUR_MAX) { alert('Enter a duration between ' + DUR_MIN + ' and ' + DUR_MAX + ' minutes.'); return; }
    if (isNaN(price) || price < 0)              { alert('Enter a valid amount.'); return; }

    /* Shared upgrade/partial-payment logic (also used by Change Therapy / Time) */
    const up = applyUpgradeBalanceMeta(b, price);

    let confirmMsg = 'CHANGE SESSION — ' + b.name + '\n\n' +
                     'From: ' + b.duration + ' min · ' + money(b.price) + '  (ends ' + minsToText(b.end_min) + ')\n' +
                     'To:   ' + dur + ' min · ' + money(price) + '  (ends ' + minsToText(b.start_min + dur) + ')\n\n' +
                     'Revenue changes by ' + money(price - b.price) + '.';
    if (up.isUpgrade) {
        confirmMsg += '\n\nGuest already paid ' + money(up.alreadyPaid) + '. Balance due: ' + money(up.balance) + '.\nThis will be shown as PENDING in the billing row.';
    }
    if (!confirm(confirmMsg + ' OK to save?')) return;

    const { data, error } = await sb.rpc('adjust_session', { p_booking_id: id, p_duration: dur, p_price: price });
    if (error) { alert('Could not save: ' + bookingDbErrorText(error)); return; }

    const msg = {
        ok: null,
        no_change: 'Nothing changed.',
        past_close: 'That would run past closing time (' + minsToText(closeOf(b.loc_id)) + ').',
        therapist_busy: 'The therapist has another booking in that extra time. Use Change therapist first, then extend.',
        room_busy: 'This room is booked by another guest in that extra time. Pick another room with the room selector first, then extend.',
        centre_full: 'The ' + CFG.labels.branchWord + ' is fully booked during the extra time.',
        busy: 'The therapist or room is busy in that extra time.',
        not_confirmed: 'Only confirmed bookings can be changed.',
        not_allowed: 'Only an owner or manager can set a custom time or amount. Pick a menu option instead.',
        bad_input: 'Check the minutes and amount.',
        no_booking: 'That booking no longer exists, or is not yours to change.'
    }[data];
    if (msg) { alert(msg); return; }
    else if (data !== 'ok') { alert('Unexpected result: ' + data); return; }

    /* Upgrade above what was already paid: keep [[PAID:amt:mode]] and flag the balance as pending */
    if (up.isUpgrade) {
        const pErr = await persistUpgradeBalance(id, up);
        if (pErr) alert('Session changed, but the balance could not be recorded: ' + pErr);
        else alert(up.message);
    }
    dvLoad();
}

/* ============================================================
   15. CHANGE THERAPY / TIME (reschedule_booking)
   ============================================================ */
async function dvRescheduleToggle(id, btn) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    /* In the Excel table layout, panels inject into the bk-panels-{id} <td> */
    const panelTd = document.querySelector('#bk-panels-' + id + ' td');
    const open = panelTd ? panelTd.querySelector('.reschedule-panel') : null;
    if (open) { const same = open.dataset.id === id; open.remove(); if (same) return; }

    const panelHtml = `<div class="reschedule-panel p-2.5 bg-orange-50 border border-orange-200 rounded-lg space-y-2" data-id="${id}">
            <div class="text-[11px] text-sand-800 font-semibold">Change Therapy / Time — ${esc(b.name)}</div>
            <div class="text-[11px] text-sand-800">Now: <strong>${esc(b.service_name)}</strong> on ${b.date} @ ${minsToText(b.start_min)}</div>
            <div class="grid sm:grid-cols-3 gap-2 text-xs">
                <select id="rs-srv-${id}" class="p-2 border border-sand-200 rounded-lg sm:col-span-3" disabled>
                    <option>Loading treatments…</option>
                </select>
                <input id="rs-date-${id}" type="date" value="${b.date}" class="p-2 border border-sand-200 rounded-lg">
                <input id="rs-time-${id}" type="time" step="300" value="${pad2(Math.floor(b.start_min/60))}:${pad2(b.start_min%60)}" class="p-2 border border-sand-200 rounded-lg">
                <button onclick="dvRescheduleSave('${id}', this)" class="py-2 bg-orange-600 text-white rounded-lg font-bold">Save Change</button>
            </div>
        </div>`;
    if (panelTd) {
        panelTd.innerHTML = panelHtml;
    } else {
        const tr = btn ? btn.closest('tr') : null;
        if (tr) tr.insertAdjacentHTML('afterend', '<tr><td colspan="7" class="px-3 pb-1 pt-0">' + panelHtml + '</td></tr>');
    }

    // Resolve the branch's menu_id UUID from branches.code (= b.loc_id)
    const { data: branchRow, error: bErr } = await sb
        .from('branches').select('menu_id').eq('code', b.loc_id).maybeSingle();

    const sel = document.getElementById('rs-srv-' + id);
    if (!sel) return;   // panel was closed while loading

    if (bErr || !branchRow || !branchRow.menu_id) {
        sel.innerHTML = '<option disabled>No treatments available</option>';
        return;
    }

    // Fetch services + options for this menu.
    // service_options columns used: id (UUID), duration_min, price, active — all exist in schema.
    const { data: svcs, error: sErr } = await sb
        .from('services')
        .select('id, code, name, service_options(id, duration_min, price, active)')
        .eq('menu_id', branchRow.menu_id)
        .eq('active', true)
        .order('name', { ascending: true });

    if (!sel.isConnected) return;   // panel closed during async fetch

    if (sErr || !svcs || !svcs.length) {
        sel.innerHTML = '<option disabled>No treatments available</option>';
        return;
    }

    // Flatten to sorted (service name, duration) pairs and emit <option value="{service_option UUID}">
    // Pre-select by matching services.code = b.service_id AND duration_min = b.duration
    const flatOpts = svcs.flatMap(s =>
        (s.service_options || [])
            .filter(o => o.active)
            .sort((a, x) => a.duration_min - x.duration_min)
            .map(o => ({ s, o }))
    );

    if (!flatOpts.length) {
        sel.innerHTML = '<option disabled>No treatments available</option>';
        return;
    }

    sel.innerHTML = flatOpts.map(({ s, o }) => {
        const selected = (s.code === b.service_id && o.duration_min === b.duration) ? ' selected' : '';
        return `<option value="${o.id}"${selected}>${esc(s.name)} — ${o.duration_min}m — ${money(o.price)}</option>`;
    }).join('');
    sel.disabled = false;
}

async function dvRescheduleSave(id, btn) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    // The select option value is now a service_options.id UUID directly
    const soId   = document.getElementById('rs-srv-' + id).value;
    const dateVal = document.getElementById('rs-date-' + id).value;
    const start  = textToMins(document.getElementById('rs-time-' + id).value);
    if (start === null) { alert('Enter a valid start time.'); return; }
    if (!soId || soId === 'Loading treatments…') { alert('Please select a valid therapy option.'); return; }

    btn.disabled = true; btn.innerText = 'Saving…';

    const { data, error } = await sb.rpc('reschedule_booking', {
        p_booking_id: id,
        p_service_option_id: soId,
        p_date: dateVal,
        p_start_min: start
    });
    btn.disabled = false; btn.innerText = 'Save Change';
    if (error) { alert('Could not save: ' + bookingDbErrorText(error)); return; }
    const rsMsg = { no_change: 'Nothing changed.', not_confirmed: 'Only confirmed bookings can be rescheduled.',
        invalid: 'That treatment is not on this branch\'s menu.', closed: 'That time is outside the branch opening hours.',
        therapist_busy: 'The primary therapist has another booking at that time.',
        th2_busy: 'The 2nd therapist has another booking at that time.',
        room_busy: 'The room is busy at the new time.',
        centre_full: 'The ' + CFG.labels.branchWord + ' is fully booked at the new time.',
        no_booking: 'Booking not found or not yours to change.' }[data];
    if (rsMsg) alert(rsMsg);
    else if (data !== 'ok') alert('Unexpected result: ' + data);
    else {
        /* The database re-prices the booking from the new treatment: read the new price back and, if it is
           higher than what the guest already paid, track the balance exactly like Change Duration. */
        const { data: fresh } = await sb.from('bookings').select('price').eq('id', id).maybeSingle();
        if (fresh && typeof fresh.price === 'number') {
            const up = applyUpgradeBalanceMeta(b, fresh.price);
            if (up.isUpgrade) {
                const pErr = await persistUpgradeBalance(id, up);
                if (pErr) alert('Booking changed, but the balance could not be recorded: ' + pErr);
                else alert(up.message);
            }
        }
    }
    dvLoad();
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
