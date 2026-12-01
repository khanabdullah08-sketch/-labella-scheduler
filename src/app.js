/* ============================================================
   1. TENANT CONFIG
   Injected at build time as window.APP_CONFIG (see scripts/build.mjs).
   Nothing client-specific may be hardcoded in this file — it lives in
   tenants/<slug>/tenant.json and tenants/<slug>/catalog.json.
   ============================================================ */
const CFG = window.APP_CONFIG;
const RULES = CFG.rules;

const SUPA_URL = CFG.supabase.url;
const SUPA_KEY = CFG.supabase.anonKey;
const sb = supabase.createClient(SUPA_URL, SUPA_KEY);

/* Two database flavours share this engine:
   legacy = the original single-tenant project (browser sends room count / price, fixed hours);
   v2     = shared multi-tenant project (database decides rooms, hours, price, reference). */
const V2 = CFG.backend === 'v2';
const TENANT = CFG.tenant;

/* Optional staff-console features, switched per client in tenant.json ("features"). Anything missing = off. */
const FEATURES = Object.assign({ addons: false, roomAssign: false, adjustSession: false }, CFG.features || {});
const ADDON_MAX = 100000;                    // same limit as the database (bookings.addon_amt)
const DUR_MIN = 15, DUR_MAX = 240;           // custom session length limits (adjust_session)

const SLOT_STEP     = RULES.slotStep;
const BUFFER_MINS   = RULES.bufferMins ?? 0; // cleaning gap between sessions (0 = back-to-back allowed)
const LEAD_MINS     = RULES.leadMins;        // minimum notice for same-day bookings
const HOLD_MINS     = RULES.holdMinutes;     // must match the hold length enforced in the database
const BOOKING_DAYS  = RULES.bookingDays;     // how many days ahead guests can book
const TH_MAX        = RULES.therapistMax;    // therapists per branch per day
const GST_PCT       = Number(RULES.digitalGstPercent) || 0;  // 5 for LaBella, 0 for Thalasso

/* ============================================================
   2. BRANCHES  (id, name, shortName, city, phone, address, rooms, menu,
                 optional openMin / closeMin overriding the tenant default)
   ============================================================ */
const LOCATIONS = CFG.branches;
const ROOMS = Object.fromEntries(LOCATIONS.map(l => [l.id, l.rooms]));
const branchOf = id => LOCATIONS.find(l => l.id === id);
const openOf   = id => { const b = branchOf(id); return b && b.openMin  != null ? b.openMin  : RULES.openMin; };
const closeOf  = id => { const b = branchOf(id); return b && b.closeMin != null ? b.closeMin : RULES.closeMin; };

/* ============================================================
   3. SERVICES MENUS  (each branch points at a named menu)
   ============================================================ */
/* The menus baked into the page (catalog.json) are only the starting point / offline fallback.
   On the v2 backend loadLiveCatalog() replaces them with the live prices from get_catalog(). */
let MENU_LIST = CFG.menus;
let MENUS = {};
const indexMenus = () => { MENUS = Object.fromEntries(LOCATIONS.map(l => [l.id, MENU_LIST[l.menu]])); };
indexMenus();
const defaultMenu = () => MENU_LIST[CFG.defaultMenu] || [];
const menuFor = id => MENUS[id] || defaultMenu();

/* Active menu — swapped when the guest picks a branch. Must be `let`, not `const`. */
let SERVICES = defaultMenu();

/** Fetch the live menu + prices (v2 only). Returns true when the page now shows live data.
 *  Any failure keeps the baked-in menu, so the page still works; the database refuses a stale price anyway. */
async function loadLiveCatalog() {
    if (!V2) return false;
    try {
        const { data, error } = await sb.rpc('get_catalog', { p_slug: TENANT });
        if (error || !data || !data.menus || typeof data.menus !== 'object') return false;
        const live = {};
        for (const [code, list] of Object.entries(data.menus)) {
            live[code] = (Array.isArray(list) ? list : [])
                .map(s => ({ ...s, options: (Array.isArray(s.options) ? s.options : [])
                    .map(o => ({ duration: Number(o.duration), price: Number(o.price) })) }))
                .filter(s => s.options.length > 0);          // every duration switched off = treatment hidden
        }
        MENU_LIST = { ...CFG.menus, ...live };
        indexMenus();
        SERVICES = bookingState.location ? menuFor(bookingState.location.id) : defaultMenu();
        if (bookingState.step <= 2) { renderCategories(); renderServices('All'); }
        dvFillSrv();
        return true;
    } catch (e) {
        console.warn('Live menu unavailable, using the built-in menu.', e);
        return false;
    }
}



/* ============================================================
   4. STATE + HELPERS
   ============================================================ */
let bookingState = { step: 1, location: null, service: null, selectedOption: null,
                     date: null, timeSlot: null, startMinutes: null, customer: {} };

let holdToken = null, holdDeadline = null, holdTicker = null;

const pad2 = n => String(n).padStart(2, '0');
const ymdLocal = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
function minsToText(m) {
    const h = Math.floor(m / 60), mm = m % 60;
    return (h % 12 || 12) + ':' + pad2(mm) + ' ' + (h >= 12 ? 'PM' : 'AM');
}
const money = n => CFG.locale.currencySymbol + (Number(n) || 0).toLocaleString(CFG.locale.numberLocale);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* ============================================================
   SPLIT-PAYMENT HELPERS
   Storage: dominant non-cash mode stored in payment_method (RPC-safe).
   Full split breakdown encoded as [[SP:mode1:amt1:mode2:amt2]] appended
   to the notes column — no schema change needed, fully backward-compat.
   ============================================================ */
const CASH_MODES = ['cash', 'membership', 'pending'];
const PM_LABELS = { pending: 'Pending', cash: 'Cash', upi: 'UPI', upi2: 'UPI 2', card: 'Card', membership: 'Membership / GC' };
const pmShort = m => PM_LABELS[m] || (m ? m.charAt(0).toUpperCase() + m.slice(1) : '?');
/* Parse [[SP:mode1:amt1:mode2:amt2]] from a notes string */
function parseSplitFromNotes(notes) {
    const m = String(notes || '').match(/\[\[SP:(\w+):(\d+):(\w+):(\d+)\]\]/);
    if (!m) return null;
    return [{ mode: m[1], amt: Number(m[2]) }, { mode: m[3], amt: Number(m[4]) }];
}
/* Strip the [[SP:...]] marker before showing notes to users */
const stripSplitNote = notes => String(notes || '').replace(/\s*\[\[SP:[^\]]+\]\]/g, '').replace(/^\s*\|\s*/, '').trim();
/* Return the dominant (first non-cash, or first) mode for a split booking */
function splitDominantMode(mode1, mode2) {
    if (!CASH_MODES.includes(mode1)) return mode1;
    if (!CASH_MODES.includes(mode2 || '')) return mode2;
    return mode1 || 'cash';
}
/* Amount subject to GST (non-cash portion of payment) */
function pmNonCashAmt(pm, totalNet, splitData) {
    if (splitData) {
        return splitData.filter(p => !CASH_MODES.includes(p.mode)).reduce((s, p) => s + p.amt, 0);
    }
    return CASH_MODES.includes(pm || 'pending') ? 0 : totalNet;
}
/* Correctly computed GST for a booking row — honours split-payment non-cash-only rule */
function computeGstAmt(b) {
    if (!GST_PCT) return b.gst_amt || 0;
    const split = parseSplitFromNotes(b.notes);
    const net = Math.max(0, (b.price || 0) + (b.addon_amt || 0) - (b.discount_amt || 0));
    const nc = pmNonCashAmt(b.payment_method || 'pending', net, split);
    return Math.round(Math.min(nc, net) * GST_PCT / 100);
}
/* Build the [[SP:...]] notes suffix and validate */
function buildSplitPayload(pm1, raw1, pm2, raw2, totalNet, requireBothAmts) {
    const a1 = Math.round(Number(raw1) || 0);
    const a2 = requireBothAmts ? Math.round(Number(raw2) || 0) : (totalNet - a1);
    if (a1 <= 0) return { err: 'Enter a valid amount for Mode 1.' };
    if (a1 >= totalNet && requireBothAmts) return { err: 'Mode 1 amount must be less than the total.' };
    if (a2 <= 0) return { err: 'Mode 2 amount cannot be zero — reduce Mode 1 amount.' };
    if (a1 + a2 !== totalNet) return { err: 'Mode 1 + Mode 2 must equal the booking total (' + money(totalNet) + ').' };
    if (pm1 === pm2) return { err: 'Mode 1 and Mode 2 must be different payment modes.' };
    const noteTag = ' [[SP:' + pm1 + ':' + a1 + ':' + pm2 + ':' + a2 + ']]';
    const dominant = splitDominantMode(pm1, pm2);
    return { noteTag, dominant, a1, a2, err: null };
}

/* ============================================================
   PARTIAL PAYMENT HELPERS  — [[PAID:amt:mode]] in notes
   When a booking already has collected payment and the therapy/
   duration is upgraded to a higher amount, we store the previously
   collected amount so the billing panel can show the balance due.
   Format: [[PAID:2500:cash]]  or  [[PAID:2500:split]] for splits.
   ============================================================ */
/** Parse [[PAID:amt:mode]] from a notes string. Returns {amt, mode} or null. */
function parsePaidFromNotes(notes) {
    const m = String(notes || '').match(/\[\[PAID:(\d+):(\w+)\]\]/);
    if (!m) return null;
    return { amt: Number(m[1]), mode: m[2] };
}
/** Strip [[PAID:...]] from notes */
const stripPaidNote = notes => String(notes || '').replace(/\s*\[\[PAID:\d+:\w+\]\]/g, '').trim();
/** Build a [[PAID:amt:mode]] tag */
const buildPaidTag = (amt, mode) => ' [[PAID:' + amt + ':' + mode + ']]';
/** Strip all metadata tags (SP and PAID) for clean user-facing display */
const stripAllMeta = notes => stripSplitNote(stripPaidNote(String(notes || '')));
/** Compute how much of the booking total is still unpaid.
 *  Returns 0 if no prior payment recorded, or if fully paid. */
function pendingBalance(b) {
    const paid = parsePaidFromNotes(b.notes);
    if (!paid) return 0;
    const netTotal = (b.price || 0) + (b.addon_amt || 0) - (b.discount_amt || 0);
    return Math.max(0, netTotal - paid.amt);
}


const capOf = id => ROOMS[id] || 4;
const nowMins = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const PHONE_CORE = CFG.locale.phonePattern;   // e.g. [6-9]\d{9}
const PHONE_RE = new RegExp('^' + PHONE_CORE + '$');
const PHONE_PREFIX_RE = new RegExp('^(00' + CFG.locale.countryCode + '|' + CFG.locale.countryCode + '|0)(?=' + PHONE_CORE + '$)');
const cleanPhone = v => String(v || '').replace(/\D/g, '').replace(PHONE_PREFIX_RE, '');

/* ---- hold countdown (length comes from tenant config) ---- */
function startHoldCountdown() {
    holdDeadline = Date.now() + HOLD_MINS * 60 * 1000;
    clearInterval(holdTicker);
    const bar = document.getElementById('holdBar');
    bar.classList.remove('hidden');
    const tick = () => {
        const left = Math.max(0, Math.round((holdDeadline - Date.now()) / 1000));
        bar.innerText = 'Slot held for you — ' + Math.floor(left / 60) + ':' + pad2(left % 60) + ' remaining';
        if (left <= 0) {
            clearInterval(holdTicker);
            bar.classList.add('hidden');
            holdToken = null;
            alert('Your ' + HOLD_MINS + '-minute hold has expired. Please choose a time again.');
            goToStep(3); renderTimeSlots();
        }
    };
    tick();
    holdTicker = setInterval(tick, 1000);
}
function stopHoldCountdown() {
    clearInterval(holdTicker);
    document.getElementById('holdBar').classList.add('hidden');
}
async function releaseHold() {
    if (!holdToken) return;
    const t = holdToken; holdToken = null; stopHoldCountdown();
    try { await sb.rpc('release_hold', { p_token: t }); } catch (e) {}
}
window.addEventListener('beforeunload', () => {
    if (holdToken) sb.rpc('release_hold', { p_token: holdToken });
});

/* ============================================================
   5. INITIALISATION
   ============================================================ */
document.addEventListener('DOMContentLoaded', () => {
    renderLocations();
    renderCategories();
    renderServices('All');
    generateDates();
    dvInitPickers();
    loadLiveCatalog();
});

/* ============================================================
   6. STEP 1 — LOCATIONS
   ============================================================ */
function renderLocations() {
    document.getElementById('locationsGrid').innerHTML = LOCATIONS.map(loc => `
        <div onclick="selectLocation('${loc.id}')" class="p-4 bg-white border border-sand-200 rounded-xl hover:border-brand-500 hover:shadow-sm cursor-pointer transition flex justify-between items-center gap-3">
            <div>
                <h3 class="font-bold text-brand-900">${esc(loc.name)}</h3>
                <p class="text-xs text-sand-800">${esc(loc.address)}</p>
            </div>
            <span class="text-xs font-semibold text-brand-600 bg-brand-50 px-2.5 py-1 rounded-full whitespace-nowrap">${esc(loc.city)}</span>
        </div>`).join('');
}
/* Show the selected branch's own opening hours on the time step. */
function applyHours(id) {
    const hrs = document.getElementById('hoursText');
    const cap = document.getElementById('capText');
    if (hrs) hrs.innerText = 'Operating Hours: ' + minsToText(openOf(id)) + ' – ' + minsToText(closeOf(id)) + ' daily.';
    if (cap) cap.innerText = 'Capped at ' + minsToText(closeOf(id));
}
async function selectLocation(id) {
    await releaseHold();
    bookingState.location = LOCATIONS.find(l => l.id === id);
    SERVICES = menuFor(id);
    applyHours(id);
    bookingState.service = null;
    bookingState.selectedOption = null;
    bookingState.startMinutes = null;
    bookingState.timeSlot = null;
    renderCategories();
    renderServices('All');
    goToStep(2);
}

/* ============================================================
   7. STEP 2 — SERVICES
   ============================================================ */
function renderCategories() {
    const categories = ['All', ...new Set(SERVICES.map(s => s.cat))];
    document.getElementById('categoryTabs').innerHTML = categories.map((cat, idx) => `
        <button onclick="filterCategory('${cat}', this)" class="px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition ${idx === 0 ? 'bg-brand-800 text-white' : 'bg-sand-100 text-brand-800 hover:bg-sand-200'}">${cat}</button>`).join('');
}
function filterCategory(cat, btnEl) {
    document.querySelectorAll('#categoryTabs button').forEach(b => {
        b.className = 'px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition bg-sand-100 text-brand-800 hover:bg-sand-200';
    });
    btnEl.className = 'px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition bg-brand-800 text-white';
    renderServices(cat);
}
function renderServices(cat) {
    const filtered = cat === 'All' ? SERVICES : SERVICES.filter(s => s.cat === cat);
    document.getElementById('servicesList').innerHTML = filtered.map(s => `
        <div class="p-4 bg-white border border-sand-200 rounded-xl space-y-3">
            <div>
                <div class="flex justify-between items-start gap-2">
                    <h3 class="font-bold text-brand-900 text-sm">${esc(s.name)}</h3>
                    <span class="text-[10px] uppercase font-bold text-brand-600 bg-brand-50 px-2 py-0.5 rounded whitespace-nowrap">${esc(s.cat)}</span>
                </div>
                <p class="text-xs text-sand-800 mt-1">${esc(s.desc)}</p>
            </div>
            <div class="flex flex-wrap gap-2 pt-1 border-t border-sand-100">
                ${s.options.map(opt => `
                    <button onclick="selectServiceOption('${s.id}', ${opt.duration}, ${opt.price})" class="flex-1 py-2 px-3 bg-sand-50 border border-sand-200 rounded-lg hover:border-brand-500 hover:bg-brand-50 transition text-left flex justify-between items-center gap-2">
                        <span class="text-xs font-medium text-brand-800">${opt.duration} Mins</span>
                        <span class="text-xs font-bold text-brand-900">${money(opt.price)}</span>
                    </button>`).join('')}
            </div>
        </div>`).join('');
}
async function selectServiceOption(serviceId, duration, price) {
    await releaseHold();
    bookingState.service = SERVICES.find(s => s.id === serviceId);
    bookingState.selectedOption = { duration, price };
    bookingState.startMinutes = null;
    bookingState.timeSlot = null;
    document.getElementById('selectedServiceDurationText').innerText = duration + ' mins';
    document.getElementById('timeNextBtn').disabled = true;
    goToStep(3);
    renderTimeSlots();
}

/* ============================================================
   8. STEP 3 — DATES & LIVE SLOTS
   ============================================================ */
function generateDates() {
    const container = document.getElementById('dateChips');
    const dates = [], today = new Date();
    for (let i = 0; i < BOOKING_DAYS; i++) { const d = new Date(today); d.setDate(today.getDate() + i); dates.push(d); }

    container.innerHTML = dates.map((d, idx) => `
        <button onclick="selectDate('${ymdLocal(d)}', this)" class="flex-shrink-0 px-4 py-2 rounded-xl border text-center transition ${idx === 0 ? 'bg-brand-800 text-white border-brand-800' : 'bg-white border-sand-200 text-brand-800 hover:border-brand-500'}">
            <div class="text-[10px] uppercase font-semibold opacity-80">${d.toLocaleDateString(CFG.locale.numberLocale, { weekday: 'short' })}</div>
            <div class="text-base font-extrabold">${d.getDate()} ${d.toLocaleDateString(CFG.locale.numberLocale, { month: 'short' })}</div>
        </button>`).join('');

    bookingState.date = ymdLocal(dates[0]);
}

async function selectDate(dateStr, btnEl) {
    await releaseHold();
    bookingState.date = dateStr;
    bookingState.timeSlot = null;
    bookingState.startMinutes = null;
    document.getElementById('timeNextBtn').disabled = true;
    if (btnEl) {
        document.querySelectorAll('#dateChips button').forEach(b => {
            b.className = 'flex-shrink-0 px-4 py-2 rounded-xl border text-center transition bg-white border-sand-200 text-brand-800 hover:border-brand-500';
        });
        btnEl.className = 'flex-shrink-0 px-4 py-2 rounded-xl border text-center transition bg-brand-800 text-white border-brand-800';
    }
    renderTimeSlots();
}

async function renderTimeSlots() {
    const container = document.getElementById('timeSlotsGrid');
    if (!bookingState.location || !bookingState.date) return;

    const duration = bookingState.selectedOption ? bookingState.selectedOption.duration : 60;
    const capacity = capOf(bookingState.location.id);
    const openAt = openOf(bookingState.location.id), closeAt = closeOf(bookingState.location.id);

    container.innerHTML = '<div class="col-span-full text-xs text-sand-800 py-4 text-center">Checking live availability…</div>';

    const { data, error } = V2
        ? await sb.rpc('get_busy_v2', {
            p_tenant: TENANT,
            p_branch: bookingState.location.id,
            p_date: bookingState.date,
            p_token: holdToken
        })
        : await sb.rpc('get_busy', {
            p_loc: bookingState.location.id,
            p_date: bookingState.date,
            p_token: holdToken
        });

    if (error) {
        container.innerHTML = '<div class="col-span-full text-xs text-red-700 py-4 text-center">Could not load availability. Check your internet, then tap the date again.</div>';
        return;
    }

    const busy = (data || []).filter(b => !b.mine);
    const isToday = bookingState.date === ymdLocal(new Date());
    const n = nowMins();
    const slots = [];

    for (let current = openAt; current <= closeAt - SLOT_STEP; current += SLOT_STEP) {
        const end = current + duration;
        let disabled = false;
        if (end > closeAt) disabled = true;
        else if (isToday && current < n + LEAD_MINS) disabled = true;
        else {
            const clashes = busy.filter(b => (current - BUFFER_MINS) < b.e_min && (end + BUFFER_MINS) > b.s_min).length;
            if (clashes >= capacity) disabled = true;
        }
        slots.push({ text: minsToText(current), start: current, disabled });
    }

    container.innerHTML = slots.map(s => `
        <button ${s.disabled ? 'disabled' : ''} data-start="${s.start}" onclick="selectTimeSlot(${s.start}, this)"
            class="py-2.5 px-2 rounded-xl border text-center transition text-xs font-bold ${s.disabled
                ? 'bg-sand-100 border-sand-200 text-sand-800 opacity-40 cursor-not-allowed line-through'
                : 'bg-white border-sand-200 text-brand-900 hover:border-brand-500 hover:bg-brand-50'}">${s.text}</button>`).join('');

    if (bookingState.startMinutes) highlightSlot(bookingState.startMinutes);
}

function highlightSlot(start) {
    const btn = document.querySelector('#timeSlotsGrid button[data-start="' + start + '"]');
    if (!btn) return;
    btn.disabled = false;
    btn.className = 'py-2.5 px-2 rounded-xl border text-center transition text-xs font-bold bg-brand-800 text-white border-brand-800 shadow-sm';
}

/* Plain-English text for the codes the hold functions return. */
function holdMessage(code) {
    if (!V2 && code !== 'full') code = 'error';      // the legacy database only ever returns 'full'
    return ({
        full:          'Sorry — that slot was just taken by someone else. Please pick another time.',
        toosoon:       'That time is too soon to book online. Please pick a later slot.',
        closed:        'That time is outside our opening hours. Please pick another slot.',
        baddate:       'That date is not open for booking. Please pick another date.',
        price_changed: 'Our prices were just updated. Please refresh the page and choose your treatment again.'
    })[code] || 'Could not hold that slot. Please check your internet and try again.';
}
async function selectTimeSlot(startMinutes, btnEl) {
    document.getElementById('timeNextBtn').disabled = true;
    const original = btnEl.innerText;
    btnEl.innerText = '…';
    await releaseHold();

    const token = 'h-' + Date.now() + '-' + Math.random().toString(36).slice(2, 9);
    const { data, error } = V2
        ? await sb.rpc('create_hold_v2', {
            p_tenant: TENANT,
            p_branch: bookingState.location.id,
            p_date: bookingState.date,
            p_start: startMinutes,
            p_service: bookingState.service.id,
            p_duration: bookingState.selectedOption.duration,
            p_token: token,
            p_price_seen: bookingState.selectedOption.price
        })
        : await sb.rpc('create_hold', {
            p_loc: bookingState.location.id,
            p_date: bookingState.date,
            p_start: startMinutes,
            p_duration: bookingState.selectedOption.duration,
            p_rooms: capOf(bookingState.location.id),
            p_token: token
        });

    if (error || data !== 'ok') {
        btnEl.innerText = original;
        alert(holdMessage(error ? 'error' : data));
        renderTimeSlots();
        return;
    }

    holdToken = token;
    bookingState.startMinutes = startMinutes;
    bookingState.timeSlot = minsToText(startMinutes);
    startHoldCountdown();
    await renderTimeSlots();
    document.getElementById('timeNextBtn').disabled = false;
}

/* ============================================================
   9. NAVIGATION
   ============================================================ */
function goToStep(stepNum) {
    bookingState.step = stepNum;
    ['stepLocation','stepService','stepTime','stepConfirm','stepSuccess'].forEach(id => {
        document.getElementById(id).classList.add('hidden');
    });
    const backBtn = document.getElementById('backBtn');
    if (stepNum > 1 && stepNum < 5) backBtn.classList.remove('hidden'); else backBtn.classList.add('hidden');

    for (let i = 1; i <= 4; i++) {
        const el = document.getElementById('stepLabel' + i);
        if (!el) continue;
        if (i === stepNum) el.className = 'text-brand-800 font-bold';
        else if (i < stepNum) el.className = 'text-brand-600 font-semibold';
        else el.className = 'text-sand-800';
    }

    if (stepNum === 1) document.getElementById('stepLocation').classList.remove('hidden');
    if (stepNum === 2) document.getElementById('stepService').classList.remove('hidden');
    if (stepNum === 3) document.getElementById('stepTime').classList.remove('hidden');
    if (stepNum === 4) { populateSummary(); document.getElementById('stepConfirm').classList.remove('hidden'); }
    if (stepNum === 5) document.getElementById('stepSuccess').classList.remove('hidden');

    window.scrollTo({ top: 0, behavior: 'smooth' });
}
function handleBackNav() { if (bookingState.step > 1) goToStep(bookingState.step - 1); }
function populateSummary() {
    document.getElementById('summaryLocation').innerText = bookingState.location.name;
    document.getElementById('summaryService').innerText  = bookingState.service.name + ' (' + bookingState.selectedOption.duration + ' Mins)';
    document.getElementById('summaryDateTime').innerText = bookingState.date + ' @ ' + bookingState.timeSlot;
    document.getElementById('summaryPrice').innerText    = money(bookingState.selectedOption.price);
    document.getElementById('summaryLocation').title = bookingState.location.address;
}

/* ============================================================
   10. STEP 4 — CONFIRM IN CLOUD, THEN WHATSAPP
   ============================================================ */
async function handleFormSubmit(e) {
    e.preventDefault();
    const submitBtn = e.target.querySelector('button[type="submit"]');
    const label = submitBtn.querySelector('span');

    const name  = document.getElementById('custName').value.trim();
    const phone = cleanPhone(document.getElementById('custPhone').value);
    const notes = document.getElementById('custNotes').value.trim() || 'None';

    if (name.length < 2) { alert('Please enter your full name.'); return; }
    if (!PHONE_RE.test(phone)) { alert(CFG.locale.phoneError); return; }
    if (!holdToken) { alert('Your ' + HOLD_MINS + '-minute hold has expired. Please choose a time again.'); goToStep(3); renderTimeSlots(); return; }

    submitBtn.disabled = true; label.innerText = 'Confirming…';
    /* legacy: the reference is made here. v2: the database issues it (guaranteed unique). */
    let refCode = CFG.brand.refPrefix + Math.floor(100000 + Math.random() * 900000);
    let status, error;
    if (V2) {
        const res = await sb.rpc('confirm_booking_v2', {
            p_tenant: TENANT,
            p_token: holdToken,
            p_name: name,
            p_phone: phone,
            p_notes: notes
        });
        error = res.error;
        status = res.data ? res.data.status : undefined;
        if (status === 'ok') refCode = res.data.ref;
    } else {
        const res = await sb.rpc('confirm_booking', {
            p_token: holdToken,
            p_ref: refCode,
            p_loc_name: bookingState.location.name,
            p_service_id: bookingState.service.id,
            p_service_name: bookingState.service.name + ' (' + bookingState.selectedOption.duration + ' Mins)',
            p_price: bookingState.selectedOption.price,
            p_name: name,
            p_phone: phone,
            p_notes: notes,
            p_source: 'online',
            p_created_by: null
        });
        error = res.error;
        status = res.data;
    }

    submitBtn.disabled = false; label.innerText = 'Confirm Booking via WhatsApp';

    if (error || status !== 'ok') {
        if (status === 'expired') {
            holdToken = null; stopHoldCountdown();
            alert('Your hold expired. Please pick a time again.');
            goToStep(3); renderTimeSlots();
        } else {
            alert('Could not save your booking. Please check your internet and try again.');
        }
        return;
    }

    holdToken = null; stopHoldCountdown();
    bookingState.refCode = refCode;
    bookingState.customer = { name, phone, notes };

    const waMsg =
'*NEW APPOINTMENT BOOKING*\n' +
'----------------------------------------\n' +
'*Ref Code:* ' + refCode + '\n' +
'*' + CFG.labels.location + ':* ' + bookingState.location.name + '\n' +
'*Service:* ' + bookingState.service.name + ' (' + bookingState.selectedOption.duration + ' Mins)\n' +
'*Date:* ' + bookingState.date + '\n' +
'*Time Slot:* ' + bookingState.timeSlot + '\n' +
'*Price:* ' + money(bookingState.selectedOption.price) + '\n\n' +
'*GUEST DETAILS:*\n' +
'*Name:* ' + name + '\n' +
'*Phone:* ' + CFG.locale.dialCode + ' ' + phone + '\n' +
'*Chat:* https://wa.me/' + CFG.locale.countryCode + phone + '\n' +
'*Notes:* ' + notes + '\n' +
'----------------------------------------\n' +
'This slot is now locked in the scheduler.';

    document.getElementById('succRef').innerText     = refCode;
    document.getElementById('succLoc').innerText     = bookingState.location.name;
    document.getElementById('succService').innerText = bookingState.service.name;
    document.getElementById('succTime').innerText    = bookingState.date + ' @ ' + bookingState.timeSlot;

    window.open('https://api.whatsapp.com/send?phone=' + bookingState.location.phone + '&text=' + encodeURIComponent(waMsg), '_blank');
    goToStep(5);
}

/* ============================================================
   11. .ICS CALENDAR FILE
   ============================================================ */
function downloadCalendarEvent() {
    if (!bookingState.date || bookingState.startMinutes == null) return;
    const [y, m, d] = bookingState.date.split('-').map(Number);
    const startLocal = new Date(y, m - 1, d, Math.floor(bookingState.startMinutes / 60), bookingState.startMinutes % 60);
    const endLocal   = new Date(startLocal.getTime() + bookingState.selectedOption.duration * 60000);
    const utc = dt => dt.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

    const ics =
'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//' + CFG.brand.calendarProdId + '//Booking Engine//EN\r\nBEGIN:VEVENT\r\n' +
'UID:' + bookingState.refCode + '@' + CFG.brand.calendarUidDomain + '\r\n' +
'DTSTAMP:' + utc(new Date()) + '\r\n' +
'DTSTART:' + utc(startLocal) + '\r\n' +
'DTEND:' + utc(endLocal) + '\r\n' +
'SUMMARY:' + bookingState.service.name + ' - ' + CFG.brand.name + '\r\n' +
'DESCRIPTION:Appointment at ' + bookingState.location.name + '. Ref: ' + bookingState.refCode + '\r\n' +
'LOCATION:' + bookingState.location.address + '\r\n' +
'STATUS:CONFIRMED\r\nEND:VEVENT\r\nEND:VCALENDAR';

    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8;' }));
    link.download = CFG.brand.icsFilePrefix + bookingState.refCode + '.ics';
    document.body.appendChild(link); link.click(); link.remove();
}

async function resetApp() {
    await releaseHold();
    bookingState = { step: 1, location: null, service: null, selectedOption: null,
                     date: null, timeSlot: null, startMinutes: null, customer: {} };
    document.getElementById('bookingForm').reset();
    generateDates();
    SERVICES = defaultMenu();
    renderCategories();
    renderServices('All');
    goToStep(1);
}

/* ============================================================
   12. DAY VIEW CONSOLE  (staff only — needs Supabase login)
   ============================================================ */
let DV = { date: null, branch: 'all', rows: [] };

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
function dvShowAdd() {
    document.getElementById('dvAdd').classList.toggle('hidden');
    /* Whenever the form is opened, sync it with the currently selected top branch. */
    dvFillSrv();
    aUpdateEnds();
    aTherRefresh();
    aTher2Refresh();
    aGstRefresh();
    aUpdateBranchLabel();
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

/* ============================================================
   12b. MENU & PRICES  (owner / manager only, v2 backend)
   The tab is hidden for every other role. That is a convenience only — the real protection is
   the database: service_options can only be changed by owner / manager logins (RLS policy
   options_write). A blocked update returns ZERO rows (not an error), so mpSave checks for that.
   ============================================================ */
const MP_MAX_PRICE = 1000000;                 // same limit as the check constraint on service_options.price
let MP = { canEdit: false, view: 'day', model: null, rows: {}, form: null };
const MP_DUR_MIN = 5, MP_DUR_MAX = 480, MP_MAX_OPTS = 10;       // same limits as the database functions

const mpIsManager = role => role === 'owner' || role === 'manager';
const mpPriceOk = raw => /^\d{1,7}$/.test(String(raw).trim()) && Number(raw) >= 1 && Number(raw) <= MP_MAX_PRICE;
const mpDirty = r => Number(String(r.raw).trim()) !== r.orig.price || r.active !== r.orig.active;
const mpDirtyRows = () => Object.values(MP.rows).filter(mpDirty);

/** Called after login (role from the staff table) and after logout (role = null). */
function dvApplyRole(role) {
    MP.canEdit = V2 && mpIsManager(role);
    MP.model = null; MP.rows = {}; MP.form = null;
    expApplyRole(role);
    document.getElementById('mpBody').innerHTML = '';
    mpFormRender();
    document.getElementById('dvTabs').classList[MP.canEdit ? 'remove' : 'add']('hidden');
    mpShow('day');
}
function mpShow(which) {
    const prices = which === 'prices' && MP.canEdit;
    MP.view = prices ? 'prices' : 'day';
    document.getElementById('mpView').classList[prices ? 'remove' : 'add']('hidden');
    document.getElementById('dvView').classList[prices ? 'add' : 'remove']('hidden');
    document.getElementById('dvTools').classList[prices ? 'add' : 'remove']('hidden');
    document.getElementById('dvTools').classList[prices ? 'remove' : 'add']('contents');   // `contents` keeps the buttons in the toolbar row
    const on = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-brand-800 text-white';
    const off = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-brand-100 text-brand-800';
    document.getElementById('dvTabDay').className = prices ? off : on;
    document.getElementById('dvTabPrices').className = prices ? on : off;
}
function dvTab(which) {
    if (MP.view === 'prices' && which !== 'prices' && mpDirtyRows().length &&
        !confirm('You have unsaved price changes. Leave without saving?')) return;
    mpShow(which);
    if (MP.view === 'prices' && !MP.model) return mpLoad();
    if (MP.view === 'prices') mpHoursRender();
}

/* ---- Branch Operating Hours Editor ---- */
/** Render one row per branch with open/close time pickers.
 *  Supports post-midnight closing times (closeMin >= 1440).
 *  When closeMin >= 1440 the time input shows (closeMin - 1440) and
 *  the "Next day" checkbox is auto-checked. Works for both legacy and v2 backends. */
function mpHoursRender() {
    const box = document.getElementById('mpHoursBody');
    if (!box || !MP.canEdit) return;
    /* Helper: values >= 1440 are wrapped: 1440 -> 00:00, 1470 -> 00:30. */
    const toHHMM = m => {
        if (m == null) return '';
        const w = m >= 1440 ? m - 1440 : m;
        const h = Math.floor(w / 60) % 24, mm = w % 60;
        return String(h).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
    };
    box.innerHTML = LOCATIONS.map(loc => {
        const rawOpen  = loc.openMin  != null ? loc.openMin  : RULES.openMin;
        const rawClose = loc.closeMin != null ? loc.closeMin : RULES.closeMin;
        const ov = toHHMM(rawOpen), cv = toHHMM(rawClose);
        const isMN = rawClose >= 1440;
        const lid = esc(loc.id);
        return `<div class="flex flex-wrap items-center gap-3 py-2 border-b border-sand-100 last:border-0">
            <span class="font-semibold text-brand-900 w-40 shrink-0">${esc(loc.name)}</span>
            <label class="flex items-center gap-1">Open
                <input type="time" id="mpHoOpen_${lid}" value="${ov}" step="1800"
                       class="p-1.5 border border-sand-200 rounded-lg text-xs">
            </label>
            <label class="flex items-center gap-1">Close
                <input type="time" id="mpHoClose_${lid}" value="${cv}" step="1800"
                       oninput="mpHoursAutoMidnight('${lid}')"
                       class="p-1.5 border border-sand-200 rounded-lg text-xs">
            </label>
            <label class="flex items-center gap-1 text-xs font-semibold text-indigo-800"
                   title="Check when the branch closes after midnight (e.g. 12:00 AM)">
                <input type="checkbox" id="mpHoMidnight_${lid}" ${isMN ? 'checked' : ''}
                       class="accent-indigo-700"> Next day (past midnight)
            </label>
            <button onclick="mpSaveHours('${lid}', this)"
                    class="px-3 py-1.5 bg-emerald-700 text-white font-bold rounded-lg text-xs">Save Hours</button>
        </div>`;
    }).join('') || '<div class="text-sand-800">No branches found.</div>';
}
/** Auto-check the "Next day" checkbox when close <= open (e.g. user picks 00:00 or 00:30). */
function mpHoursAutoMidnight(locId) {
    const ov = document.getElementById('mpHoOpen_'      + locId)?.value;
    const cv = document.getElementById('mpHoClose_'     + locId)?.value;
    const cb = document.getElementById('mpHoMidnight_'  + locId);
    if (!ov || !cv || !cb) return;
    const toM = v => { const [h, m] = v.split(':').map(Number); return h * 60 + m; };
    if (toM(cv) <= toM(ov)) cb.checked = true;
}

/** Save hours for one branch by calling manager_update_branch_hours(p_branch_id, p_open_min, p_close_min).
 *  When "Next day (past midnight)" is checked, 1440 is added so
 *  00:00 saves as 1440 and 00:30 saves as 1470. */
async function mpSaveHours(locId, btn) {
    if (!MP.canEdit) return;
    const toMins = v => { if (!v) return null; const [h, m] = v.split(':').map(Number); return h * 60 + m; };
    const openVal  = document.getElementById('mpHoOpen_'  + locId)?.value;
    const closeVal = document.getElementById('mpHoClose_' + locId)?.value;
    const openMin  = toMins(openVal);
    let   closeMin = toMins(closeVal);
    if (openMin == null || closeMin == null) { alert('Enter both opening and closing times.'); return; }
    // Apply next-day offset: checkbox checked OR auto-detect (close <= open with a small AM value)
    const mnCb = document.getElementById('mpHoMidnight_' + locId);
    if (mnCb ? mnCb.checked : (closeMin <= openMin && closeMin <= 30)) closeMin += 1440;
    if (closeMin <= openMin) { alert('Closing time must be after opening time (or tick "Next day (past midnight)").'); return; }
    btn.disabled = true; btn.innerText = 'Saving…';
    const { data, error } = await sb.rpc('manager_update_branch_hours', {
        p_branch_id: locId, p_open_min: openMin, p_close_min: closeMin
    });
    btn.disabled = false; btn.innerText = 'Save Hours';
    if (error) { alert('Could not save: ' + error.message); return; }
    if (data && data !== 'ok') { alert('Could not save: ' + data); return; }
    /* Patch the in-memory branch so openOf()/closeOf() reflects the new hours immediately. */
    const loc = LOCATIONS.find(l => l.id === locId);
    if (loc) { loc.openMin = openMin; loc.closeMin = closeMin; }
    alert('Hours saved for ' + (loc ? loc.name : locId) + '.');
    await loadLiveCatalog();     // refresh time slots on booking page
}

/** Read menus, treatments and durations (including switched-off ones) straight from the tables. */
async function mpLoad(force, keepEdits) {
    if (!MP.canEdit) return;
    if (force && !keepEdits && mpDirtyRows().length && !confirm('Reloading discards your unsaved price changes. Continue?')) return;
    const kept = keepEdits ? MP.rows : {};          // after adding a treatment, unsaved price edits stay on screen
    document.getElementById('mpBody').innerHTML = '<div class="p-6 text-sand-800 text-sm">Loading…</div>';
    const [m, s, o] = await Promise.all([
        sb.from('menus').select('id,code,name').order('name'),
        sb.from('services').select('id,menu_id,code,category,name,description,sort,active').order('sort').order('code'),
        sb.from('service_options').select('id,service_id,duration_min,price,active,sort').order('sort').order('duration_min')
    ]);
    const failed = m.error || s.error || o.error;
    if (failed) {
        document.getElementById('mpBody').innerHTML = '<div class="p-4 text-rose-700 text-sm">Could not load the menu: ' + esc(failed.message) + '</div>';
        return;
    }
    MP.model = { menus: m.data || [], services: s.data || [], options: o.data || [] };
    MP.rows = {};
    for (const op of MP.model.options) {
        const prev = kept[op.id];
        MP.rows[op.id] = { id: op.id, serviceId: op.service_id, duration: op.duration_min,
                           orig: { price: op.price, active: !!op.active },
                           raw: prev ? prev.raw : String(op.price), active: prev ? prev.active : !!op.active };
    }
    mpRender();
    mpHoursRender();
}
function mpRender() {
    if (!MP.model) return;
    const { menus, services, options } = MP.model;
    // order the menus the way the branches are listed, and name each group after its branches
    const rank = code => { const i = LOCATIONS.findIndex(l => l.menu === code); return i < 0 ? 999 : i; };
    const html = [...menus].sort((a, b) => rank(a.code) - rank(b.code)).map(menu => {
        const branches = LOCATIONS.filter(l => l.menu === menu.code).map(l => l.name);
        const items = services.filter(sv => sv.menu_id === menu.id).map(sv => {
            const opts = options.filter(op => op.service_id === sv.id);
            if (!opts.length) return '';
            return `<div class="py-2.5 border-t border-sand-200 first:border-t-0">
                <div class="text-xs font-bold text-brand-900">${esc(sv.name)}
                    <span class="font-normal text-sand-800">· ${esc(sv.category)}</span>
                    ${sv.active ? '' : '<span class="ml-1 px-1.5 py-0.5 bg-rose-100 text-rose-800 rounded text-[10px]">treatment switched off</span>'}
                    <button onclick="mpOpenDur('${esc(sv.id)}')" class="ml-2 underline font-semibold text-brand-600">+ duration</button>
                    <button onclick="mpOpenEdit('${esc(sv.id)}')" class="ml-1 underline font-semibold text-brand-600">edit details</button></div>
                <div class="mt-1.5 space-y-1.5">${opts.map(op => {
                    const r = MP.rows[op.id];
                    return `<div id="mpRow_${esc(op.id)}" class="flex items-center gap-3 text-xs rounded-lg px-2 py-1 ${mpDirty(r) ? 'bg-amber-50' : ''}">
                        <span class="w-16 text-sand-800">${r.duration} min</span>
                        <label class="flex items-center gap-1">${esc(CFG.locale.currencySymbol)}
                            <input type="number" min="1" max="${MP_MAX_PRICE}" step="1" inputmode="numeric" value="${esc(r.raw)}"
                                   oninput="mpEdit('${esc(op.id)}','price',this.value)" class="w-24 p-1.5 border border-sand-200 rounded-lg"></label>
                        <label class="flex items-center gap-1"><input type="checkbox" ${r.active ? 'checked' : ''}
                                   onchange="mpEdit('${esc(op.id)}','active',this.checked)"> Active</label>
                    </div>`;
                }).join('')}</div></div>`;
        }).join('');
        return `<div class="bg-white border border-sand-200 rounded-xl p-4">
            <div class="flex items-start justify-between gap-2"><div class="text-sm font-bold text-brand-900">${esc(branches.length ? branches.join(' · ') : menu.name)}</div>
                <button onclick="mpOpenAdd('${esc(menu.code)}')" class="px-2.5 py-1 bg-emerald-100 text-emerald-800 rounded-lg text-[11px] font-bold whitespace-nowrap">+ Add ${esc(CFG.labels.serviceSummary.toLowerCase())}</button></div>
            <div class="text-[11px] text-sand-800 mb-1">${esc(menu.name)}</div>${items}</div>`;
    }).join('');
    document.getElementById('mpBody').innerHTML = html || '<div class="p-4 text-sm text-sand-800">No menu found for this site.</div>';
    mpRefreshSave();
}
function mpRefreshSave() {
    const n = mpDirtyRows().length;
    const b = document.getElementById('mpSave');
    b.disabled = n === 0;
    b.innerText = n ? 'Save ' + n + ' change' + (n === 1 ? '' : 's') : 'Save changes';
}
function mpEdit(id, field, value) {
    const r = MP.rows[id];
    if (!r) return;
    if (field === 'price') r.raw = String(value);
    else r.active = !!value;
    const row = document.getElementById('mpRow_' + id);
    if (row) row.classList[mpDirty(r) ? 'add' : 'remove']('bg-amber-50');
    mpRefreshSave();
}

async function mpSave(btn) {
    const dirty = mpDirtyRows();
    if (!MP.canEdit || !dirty.length) return;
    const nameOf = r => {
        const sv = MP.model.services.find(x => x.id === r.serviceId);
        const menu = sv && MP.model.menus.find(x => x.id === sv.menu_id);
        const br = menu ? LOCATIONS.filter(l => l.menu === menu.code).map(l => l.shortName || l.name).join('/') : '';
        return (br ? br + ' · ' : '') + (sv ? sv.name : 'Treatment') + ' ' + r.duration + ' min';
    };
    const bad = dirty.filter(r => !mpPriceOk(r.raw));
    if (bad.length) {
        alert('Enter a whole-rupee price between 1 and ' + MP_MAX_PRICE.toLocaleString(CFG.locale.numberLocale) + ' for:\n' + bad.map(nameOf).join('\n'));
        return;
    }
    const lines = dirty.map(r => nameOf(r) + ': ' + money(r.orig.price) + ' → ' + money(Number(r.raw)) +
                                 (r.active !== r.orig.active ? (r.active ? '  (switched ON)' : '  (switched OFF)') : ''));
    if (!confirm('Save ' + dirty.length + ' change(s)? They go live on the booking page immediately.\n\n' + lines.join('\n'))) return;

    btn.disabled = true; btn.innerText = 'Saving…';
    const results = await Promise.all(dirty.map(async r => {
        const price = Number(String(r.raw).trim());
        const { data, error } = await sb.from('service_options').update({ price, active: r.active }).eq('id', r.id).select('id,price,active');
        if (error) return { r, ok: false, why: error.message };
        // a login without permission gets no error, just no row back
        if (!data || data.length !== 1) return { r, ok: false, why: 'not allowed (only an owner or manager can change prices)' };
        r.orig = { price: data[0].price, active: !!data[0].active };
        r.raw = String(data[0].price); r.active = !!data[0].active;
        return { r, ok: true };
    }));
    const failed = results.filter(x => !x.ok);
    for (const x of results) {
        const o = x.ok && MP.model.options.find(z => z.id === x.r.id);
        if (o) { o.price = x.r.orig.price; o.active = x.r.orig.active; }
    }
    mpRender();
    await loadLiveCatalog();                  // this page now shows the new prices too
    alert(failed.length
        ? (results.length - failed.length) + ' saved, ' + failed.length + ' NOT saved:\n' + failed.map(x => nameOf(x.r) + ' — ' + x.why).join('\n')
        : 'Saved. The booking page now shows the new prices.');
}
/* ---- 12c. add a treatment / add a duration / edit details (owner / manager) ----
   Each action is one database function call (manager_add_service, manager_add_option, manager_update_service)
   that validates everything and writes nothing if anything is wrong. The checks below only save a round trip. */
const MP_WHY = {
    forbidden: 'only an owner or manager can change the menu',
    badname: 'the name must be 2 to 80 characters',
    badcategory: 'the category must be 2 to 40 characters',
    baddescription: 'the description is too long (300 characters at most)',
    invalid_menu: 'that menu was not found',
    badoptions: 'add between 1 and ' + MP_MAX_OPTS + ' durations, each with minutes and a price',
    badduration: 'minutes must be a whole number from ' + MP_DUR_MIN + ' to ' + MP_DUR_MAX,
    badprice: 'the price must be a whole number from 1 to ' + MP_MAX_PRICE.toLocaleString(CFG.locale.numberLocale),
    dupduration: 'that duration already exists for this treatment (it may be switched off: tick Active instead)',
    dupname: 'a treatment with that name is already on the menu (it may be switched off)',
    toolong: 'that is longer than the branch is open',
    not_found: 'that treatment was not found'
};
const mpWhy = code => MP_WHY[code] || ('unexpected result: ' + code);
const mpIntOk = (raw, lo, hi) => /^\d{1,7}$/.test(String(raw).trim()) && Number(raw) >= lo && Number(raw) <= hi;

function mpOpenAdd(menuCode) {
    if (!MP.canEdit || !MP.model) return;
    const menu = MP.model.menus.find(m => m.code === menuCode); if (!menu) return;
    MP.form = { kind: 'add', menus: [menuCode], category: '', name: '', desc: '', opts: [{ d: '', p: '' }] };
    mpFormRender();
}
function mpOpenDur(serviceId) {
    if (!MP.canEdit || !MP.model) return;
    if (!MP.model.services.find(s => s.id === serviceId)) return;
    MP.form = { kind: 'dur', serviceId, d: '', p: '' };
    mpFormRender();
}
function mpOpenEdit(serviceId) {
    if (!MP.canEdit || !MP.model) return;
    const s = MP.model.services.find(x => x.id === serviceId); if (!s) return;
    MP.form = { kind: 'edit', serviceId, category: s.category, name: s.name, desc: s.description || '', active: !!s.active };
    mpFormRender();
}
function mpFormCancel() { MP.form = null; mpFormRender(); }
/** Keep what is typed in the form (it is re-rendered when a row is added or removed). */
function mpFormSet(field, value, idx) {
    const f = MP.form; if (!f) return;
    if (field === 'd' || field === 'p') { if (f.kind === 'add') f.opts[idx][field] = value; else f[field] = value; }
    else if (field === 'active') f.active = !!value;
    else f[field] = value;
}
function mpFormToggleMenu(code, on) {
    const f = MP.form; if (!f || f.kind !== 'add') return;
    f.menus = on ? [...new Set([...f.menus, code])] : f.menus.filter(c => c !== code);
}
function mpFormRow(add) {
    const f = MP.form; if (!f || f.kind !== 'add') return;
    if (add && f.opts.length < MP_MAX_OPTS) f.opts.push({ d: '', p: '' });
    else if (!add && f.opts.length > 1) f.opts.pop();
    mpFormRender();
}

const MP_IN = 'p-2 border border-sand-200 rounded-lg text-xs';
function mpFormRender() {
    const box = document.getElementById('mpForm'); const f = MP.form;
    if (!f || !MP.model) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    const cur = esc(CFG.locale.currencySymbol);
    const head = t => `<div class="flex items-center justify-between"><strong class="text-sm text-brand-900">${t}</strong>
        <button onclick="mpFormCancel()" class="text-xs text-sand-800 underline">Cancel</button></div>`;
    const foot = (fn, label) => `<button onclick="${fn}(this)" class="w-full py-2.5 bg-emerald-700 text-white font-bold rounded-lg text-xs">${label}</button>`;
    let html = '';
    if (f.kind === 'add') {
        const cats = [...new Set(MP.model.services.map(s => s.category))].sort();
        const menuBoxes = MP.model.menus.map(m => {
            const br = LOCATIONS.filter(l => l.menu === m.code).map(l => l.shortName || l.name).join(' / ') || m.name;
            return `<label class="flex items-center gap-1.5"><input type="checkbox" ${f.menus.includes(m.code) ? 'checked' : ''}
                onchange="mpFormToggleMenu('${esc(m.code)}', this.checked)"> ${esc(br)}</label>`;
        }).join('');
        html = head('Add a new ' + esc(CFG.labels.serviceSummary.toLowerCase())) + `
            <div class="grid sm:grid-cols-2 gap-2">
                <input value="${esc(f.name)}" maxlength="80" placeholder="Name" oninput="mpFormSet('name', this.value)" class="${MP_IN}">
                <input value="${esc(f.category)}" list="mpCats" maxlength="40" placeholder="Category (pick or type a new one)" oninput="mpFormSet('category', this.value)" class="${MP_IN}">
                <datalist id="mpCats">${cats.map(c => `<option value="${esc(c)}"></option>`).join('')}</datalist>
            </div>
            <textarea maxlength="300" rows="2" placeholder="Short description for guests (optional)" oninput="mpFormSet('desc', this.value)" class="${MP_IN} w-full">${esc(f.desc)}</textarea>
            <div class="text-[11px] text-sand-800">Add to: <span class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-brand-900 mt-1">${menuBoxes}</span></div>
            <div class="space-y-1.5">${f.opts.map((o, i) => `<div class="flex items-center gap-2 text-xs">
                <input value="${esc(o.d)}" inputmode="numeric" placeholder="Minutes" oninput="mpFormSet('d', this.value, ${i})" class="w-24 ${MP_IN}"> min
                <span>${cur}</span><input value="${esc(o.p)}" inputmode="numeric" placeholder="Price" oninput="mpFormSet('p', this.value, ${i})" class="w-28 ${MP_IN}"></div>`).join('')}
                <div class="flex gap-3 text-xs"><button onclick="mpFormRow(true)" class="underline font-semibold text-brand-600">+ another duration</button>
                ${f.opts.length > 1 ? '<button onclick="mpFormRow(false)" class="underline text-sand-800">remove last</button>' : ''}</div></div>`
            + foot('mpSubmitAdd', 'Add to the menu');
    } else if (f.kind === 'dur') {
        const s = MP.model.services.find(x => x.id === f.serviceId);
        html = head('Add a duration to ' + esc(s ? s.name : '')) + `
            <div class="flex items-center gap-2 text-xs">
                <input value="${esc(f.d)}" inputmode="numeric" placeholder="Minutes" oninput="mpFormSet('d', this.value)" class="w-24 ${MP_IN}"> min
                <span>${cur}</span><input value="${esc(f.p)}" inputmode="numeric" placeholder="Price" oninput="mpFormSet('p', this.value)" class="w-28 ${MP_IN}"></div>`
            + foot('mpSubmitDur', 'Add duration');
    } else {
        html = head('Edit details') + `
            <div class="grid sm:grid-cols-2 gap-2">
                <input value="${esc(f.name)}" maxlength="80" oninput="mpFormSet('name', this.value)" class="${MP_IN}">
                <input value="${esc(f.category)}" maxlength="40" oninput="mpFormSet('category', this.value)" class="${MP_IN}"></div>
            <textarea maxlength="300" rows="2" oninput="mpFormSet('desc', this.value)" class="${MP_IN} w-full">${esc(f.desc)}</textarea>
            <label class="flex items-center gap-1.5 text-xs"><input type="checkbox" ${f.active ? 'checked' : ''} onchange="mpFormSet('active', this.checked)">
                Active (untick to hide this ${esc(CFG.labels.serviceSummary.toLowerCase())} from guests and from phone / walk-in booking)</label>`
            + foot('mpSubmitEdit', 'Save details');
    }
    box.innerHTML = html; box.classList.remove('hidden');
}

/** Shared tail of every form submit: call the database, explain a refusal, refresh the editor and the live menu. */
async function mpFormCall(btn, label, rpcName, args, done) {
    btn.disabled = true; btn.innerText = 'Saving…';
    const { data, error } = await sb.rpc(rpcName, args);
    btn.disabled = false; btn.innerText = label;
    if (error) { alert('Could not save: ' + error.message); return; }
    if (!data || data.status !== 'ok') { alert('Not saved — ' + mpWhy(data && data.status) + '.'); return; }
    MP.form = null; mpFormRender();
    await mpLoad(true, true);            // reload the tables; unsaved price edits stay on screen
    await loadLiveCatalog();             // guests and the walk-in form see it now
    alert(done(data));
}

const mpClean = s => String(s || '').replace(/\s+/g, ' ').trim();

async function mpSubmitAdd(btn) {
    const f = MP.form; if (!MP.canEdit || !f || f.kind !== 'add') return;
    const name = mpClean(f.name), category = mpClean(f.category), desc = String(f.desc || '').trim();
    if (name.length < 2 || name.length > 80) { alert('Enter a name (2 to 80 characters).'); return; }
    if (category.length < 2 || category.length > 40) { alert('Enter a category (2 to 40 characters).'); return; }
    if (desc.length > 300) { alert('The description is too long (300 characters at most).'); return; }
    if (!f.menus.length) { alert('Tick at least one menu to add it to.'); return; }
    const opts = [];
    for (const o of f.opts) {
        if (!mpIntOk(o.d, MP_DUR_MIN, MP_DUR_MAX)) { alert('Minutes must be a whole number from ' + MP_DUR_MIN + ' to ' + MP_DUR_MAX + '.'); return; }
        if (!mpPriceOk(o.p)) { alert('Enter a whole-rupee price between 1 and ' + MP_MAX_PRICE.toLocaleString(CFG.locale.numberLocale) + '.'); return; }
        opts.push({ duration: Number(o.d), price: Number(o.p) });
    }
    if (new Set(opts.map(o => o.duration)).size !== opts.length) { alert('Each duration can only be listed once.'); return; }
    const where = MP.model.menus.filter(m => f.menus.includes(m.code))
        .map(m => LOCATIONS.filter(l => l.menu === m.code).map(l => l.shortName || l.name).join('/') || m.name).join(' and ');
    if (!confirm('Add "' + name + '" (' + category + ') to ' + where + '?\n\n' +
                 opts.map(o => o.duration + ' min · ' + money(o.price)).join('\n') +
                 '\n\nGuests can book it straight away.')) return;
    await mpFormCall(btn, 'Add to the menu', 'manager_add_service',
        { p_menus: f.menus, p_category: category, p_name: name, p_description: desc, p_options: opts },
        d => '"' + name + '" was added to ' + d.count + ' menu' + (d.count === 1 ? '' : 's') + '. The booking page shows it now.');
}

async function mpSubmitDur(btn) {
    const f = MP.form; if (!MP.canEdit || !f || f.kind !== 'dur') return;
    if (!mpIntOk(f.d, MP_DUR_MIN, MP_DUR_MAX)) { alert('Minutes must be a whole number from ' + MP_DUR_MIN + ' to ' + MP_DUR_MAX + '.'); return; }
    if (!mpPriceOk(f.p)) { alert('Enter a whole-rupee price between 1 and ' + MP_MAX_PRICE.toLocaleString(CFG.locale.numberLocale) + '.'); return; }
    const s = MP.model.services.find(x => x.id === f.serviceId);
    if (!confirm('Add ' + f.d + ' min · ' + money(Number(f.p)) + ' to "' + (s ? s.name : '') + '"?')) return;
    await mpFormCall(btn, 'Add duration', 'manager_add_option',
        { p_service: f.serviceId, p_duration: Number(f.d), p_price: Number(f.p) },
        () => 'Duration added. The booking page shows it now.');
}

async function mpSubmitEdit(btn) {
    const f = MP.form; if (!MP.canEdit || !f || f.kind !== 'edit') return;
    const name = mpClean(f.name), category = mpClean(f.category), desc = String(f.desc || '').trim();
    if (name.length < 2 || name.length > 80) { alert('Enter a name (2 to 80 characters).'); return; }
    if (category.length < 2 || category.length > 40) { alert('Enter a category (2 to 40 characters).'); return; }
    if (desc.length > 300) { alert('The description is too long (300 characters at most).'); return; }
    if (!f.active && !confirm('"' + name + '" will be hidden from guests and from phone / walk-in booking. Continue?')) return;
    await mpFormCall(btn, 'Save details', 'manager_update_service',
        { p_service: f.serviceId, p_category: category, p_name: name, p_description: desc, p_active: !!f.active },
        () => 'Saved.');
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
    const pmBreak  = ['cash','upi','upi2','card','membership','pending'].map(pm => {
        const c = live.filter(b => b.payment_method === pm).length;
        return c ? (pm === 'upi2' ? 'UPI2' : pm.charAt(0).toUpperCase() + pm.slice(1)) + ' ' + c : '';
    }).filter(Boolean).join(' · ') || 'All pending';
    const kCard = (a, b, c) => `<div class="bg-white border border-sand-200 rounded-xl p-3">
        <div class="text-[10px] uppercase tracking-wide text-sand-800">${a}</div>
        <div class="text-xl font-extrabold text-brand-900">${b}</div>
        <div class="text-[10px] text-sand-800">${c}</div></div>`;
    const revSub = (pendingAmt > 0 ? (money(pendingAmt) + ' pending unpaid · ') : '') +
                   (addons ? 'incl. ' + money(addons) + ' add-ons' : 'paid bookings only');
    document.getElementById('dvKpi').innerHTML =
        kCard('Bookings', live.length, (DV.rows.length - live.length) + ' cancelled / no-show') +
        kCard('Net Revenue', money(netRev), revSub) +
        kCard('Discounts', discounts ? '-' + money(discounts) : '—', discounts ? 'applied today' : 'none today') +
        kCard('Payment Modes', pmBreak.split(' · ')[0] || '—', pmBreak) +
        (GST_PCT > 0 ? kCard('GST + Grand Total', money(grandTotal), '+' + money(gstTotal) + ' GST (' + GST_PCT + '%)') : '') +
        kCard('In session now', isToday ? busy + ' / ' + total : '—', isToday ? 'rooms occupied' : 'not today');
}

/* Click-timer state for unassigned blocks (single-click vs double-click) */
const _dvClickTimers = {};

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
        /* ---- TRUE-MINUTE PROPORTIONAL ROOM VIEW (flexbox multi-column) ---- */
        const PX = 2;                               // 2px per minute
        const openMin  = hrs.open;
        const closeMin = hrs.close;
        const totalH   = (closeMin - openMin) * PX;
        const k = capOf(DV.branch);
        const inSession = x => isToday && x.start_min <= n && (x.actual_end_min || x.end_min) > n;
        const first = x => esc(String(x.name || '').split(' ')[0]);
        /* Feature 3: also show PENDING for bookings with a partial balance still due */
        const isPending = x => !x.payment_method || x.payment_method === 'pending'
            || (parsePaidFromNotes(x.notes) && Math.max(0, (x.price||0)+(x.addon_amt||0)-(x.discount_amt||0) - parsePaidFromNotes(x.notes).amt) > 0);
        const therNames = b => {
            const t1 = b.therapist_name ? esc(b.therapist_name) : '';
            const t2name = b.therapist_id_2 ? (TH.roster.find(r => r.therapist_id === b.therapist_id_2)?.name || '') : '';
            const t2 = t2name ? esc(t2name) : '';
            return (t1 && t2) ? t1 + ' + ' + t2 : (t1 || t2);
        };

        /* ---- Time column: one explicit 60px block per 30-min slot ---- */
        let timeCells = '';
        for (let t = openMin; t < closeMin; t += 30) {
            timeCells += `<div style="height:60px;border-bottom:1px solid #e2e8f0;padding:2px 4px;` +
                `box-sizing:border-box;font-size:9px;color:#9ca3af;white-space:nowrap;">${minsToText(t)}</div>`;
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
        const timeCol = `<div style="width:76px;flex-shrink:0;position:relative;border-right:1px solid #e2e8f0;">${timeCells}${nowOverlay}</div>`;

        /* ---- Sticky header cells ---- */
        const unHeader = `<div style="flex:1;min-width:140px;padding:4px 6px;font-weight:700;font-size:11px;` +
            `color:#92400e;border-right:1px solid #e2e8f0;white-space:nowrap;">Unassigned</div>`;
        const roomHeaders = Array.from({length:k},(_,i) => {
            const busy = live.some(x => x.room_no === i + 1 && inSession(x));
            return `<div style="flex:1;min-width:140px;padding:4px 6px;font-weight:700;font-size:11px;` +
                `color:#1e3a5f;border-right:1px solid #e2e8f0;white-space:nowrap;">Room ${i+1}` +
                (isToday ? `<div style="font-size:10px;font-weight:600;color:${busy?'#be123c':'#047857'};">${busy?'Busy':'Free'}</div>` : '') + '</div>';
        }).join('');

        /* ---- Booking block builder ---- */
        const makeBlock = (b, isUn) => {
            const top  = (b.start_min - openMin) * PX;
            const h    = Math.max(b.duration * 2 - 2, 24);
            const tn   = therNames(b);
            const dur  = b.duration ? b.duration + 'm' : '';
            const pend = isPending(b)
                ? '<span style="font-size:8px;background:#fecaca;color:#7f1d1d;border-radius:3px;padding:0 2px;margin-left:2px;font-weight:700;">PENDING</span>'
                : '';
            if (isUn) {
                return `<div data-bid="${b.id}" style="position:absolute;top:${top}px;left:3px;right:3px;height:${h}px;` +
                    `background:${inSession(b)?'#fef3c7':'#fef9c3'};border:1px solid #f59e0b;border-radius:4px;` +
                    `overflow:hidden;padding:2px 3px;box-sizing:border-box;cursor:pointer;z-index:2;" ` +
                    `title="Click: assign room \xB7 Dbl-click: open booking" ` +
                    `onclick="dvUnassignedClick('${b.id}',this,event)" ondblclick="dvUnassignedDblClick('${b.id}',event)">` +
                    `<div style="font-size:9px;font-weight:700;line-height:1.3;">${minsToText(b.start_min)} ${first(b)}` +
                    (dur?`<span style="font-size:8px;opacity:0.7;margin-left:2px;">${esc(dur)}</span>`:'') + pend + '</div>' +
                    (tn&&h>28?`<div style="font-size:8px;opacity:0.7;line-height:1.2;">${tn}</div>`:'') + '</div>';
            } else {
                const bg  = inSession(b) ? '#fee2e2' : '#d1fae5';
                const brd = inSession(b) ? '#f87171' : '#34d399';
                return `<div style="position:absolute;top:${top}px;left:3px;right:3px;height:${h}px;` +
                    `background:${bg};border:1px solid ${brd};border-radius:4px;` +
                    `overflow:hidden;padding:2px 3px;box-sizing:border-box;cursor:pointer;z-index:2;" ` +
                    `title="Click to open billing" onclick="dvJumpToBooking('${b.id}')">` +
                    `<div style="font-size:9px;font-weight:700;line-height:1.3;">${minsToText(b.start_min)} ${first(b)}` +
                    (dur?`<span style="font-size:8px;opacity:0.7;margin-left:2px;">${esc(dur)}</span>`:'') + pend + '</div>' +
                    (h>22?`<div style="font-size:8px;line-height:1.2;">${esc(String(b.service_name||'').slice(0,20))}</div>`:'') +
                    (tn&&h>36?`<div style="font-size:8px;opacity:0.7;line-height:1.2;">${tn}</div>`:'') + '</div>';
            }
        };

        /* ---- Data columns: repeating 30-min gridlines via CSS gradient ---- */
        const dataColStyle = `flex:1;min-width:140px;position:relative;border-right:1px solid #e2e8f0;height:${totalH}px;` +
            `background:repeating-linear-gradient(to bottom,transparent 0px,transparent 59px,#e2e8f0 59px,#e2e8f0 60px);`;
        const unCol    = `<div style="${dataColStyle}">${live.filter(x=>!x.room_no).map(b=>makeBlock(b,true)).join('')}${nowBar}</div>`;
        const roomCols = Array.from({length:k},(_,i) =>
            `<div style="${dataColStyle}">${live.filter(x=>x.room_no===i+1).map(b=>makeBlock(b,false)).join('')}${nowBar}</div>`
        ).join('');

        document.getElementById('dvGrid').innerHTML =
            `<div style="font-size:11px;overflow-x:auto;">` +
            /* sticky header row */
            `<div style="display:flex;width:100%;position:sticky;top:0;z-index:20;background:#f1f5f9;border-bottom:1px solid #e2e8f0;">` +
            `<div style="width:76px;flex-shrink:0;padding:4px 6px;font-size:10px;color:#6b7280;border-right:1px solid #e2e8f0;">Time</div>` +
            unHeader + roomHeaders + `</div>` +
            /* body */
            `<div style="display:flex;width:100%;height:${totalH}px;">` +
            timeCol + unCol + roomCols + `</div></div>`;
    }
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

/* FIX #2: Click on Unassigned block → inline room-picker popover */
function dvOpenRoomPicker(id, el) {
    document.querySelectorAll('.dv-room-picker').forEach(p => p.remove());
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const k = capOf(b.loc_id);
    const opts = Array.from({ length: k }, (_, i) => {
        const r = i + 1;
        const clash = DV.rows.find(x => x.id !== b.id && x.loc_id === b.loc_id && x.status === 'confirmed'
            && x.room_no === r && x.start_min < b.end_min && x.end_min > b.start_min);
        const label = 'Room ' + r + (clash ? ' — busy ' + minsToText(clash.start_min) + '–' + minsToText(clash.end_min) : ' — FREE');
        const dis = clash ? ' opacity-40 cursor-not-allowed' : ' hover:bg-amber-200 cursor-pointer';
        return `<div class="px-3 py-1.5 text-xs font-semibold${dis}" ${clash ? '' : `onclick="dvAssignRoomFromGrid('${b.id}',${r},this.closest('.dv-room-picker'))"`}>${esc(label)}</div>`;
    }).join('');
    const picker = document.createElement('div');
    picker.className = 'dv-room-picker absolute z-50 bg-white border border-amber-300 rounded-xl shadow-lg py-1 min-w-max text-left';
    picker.style.cssText = 'top:100%;left:0;margin-top:2px';
    picker.innerHTML = `<div class="px-3 py-1 text-[10px] font-bold text-amber-800 uppercase tracking-wide border-b border-amber-100">Assign Room — ${esc(b.name)}</div>` +
        opts + `<div class="px-3 py-1.5 text-xs text-sand-800 hover:bg-sand-100 cursor-pointer border-t border-sand-100 mt-1" onclick="this.closest('.dv-room-picker').remove()">Cancel</div>`;
    el.style.position = 'relative';
    el.appendChild(picker);
    setTimeout(() => document.addEventListener('click', function _c(e) {
        if (!picker.contains(e.target) && !el.contains(e.target)) { picker.remove(); document.removeEventListener('click', _c); }
    }), 10);
}
async function dvAssignRoomFromGrid(id, room, pickerEl) {
    if (pickerEl) pickerEl.remove();
    const { data, error } = await sb.rpc('assign_room', { p_booking_id: id, p_room: room });
    if (error) alert('Could not assign: ' + error.message);
    else if (data === 'busy') alert('That room is already in use during this session.');
    else if (data !== 'ok') alert('Not assigned: ' + data);
    dvLoad();
}

/* FIX #2: Click on assigned room block → jump to booking row + open billing section */
function dvJumpToBooking(id) {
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
        const th2name    = b.therapist_id_2
            ? (TH.roster.find(r => r.therapist_id === b.therapist_id_2)?.name || b.therapist_id_2)
            : '';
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
        const therCell = b.therapist_name
            ? esc(b.therapist_name) + (th2name ? '<br><span class="text-[10px] text-purple-700">+' + esc(th2name) + '</span>' : '')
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
    const { error } = await sb.from('bookings').update({ name: newName }).eq('id', id);
    if (error) { alert('Could not save name: ' + error.message); return; }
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

function staffBookingReason(code) {
    return ({
        forbidden:            'your account is not allowed to book for this branch',
        invalid:              'that branch, treatment or duration is not on the menu',
        badname:              'the guest name is too short',
        badphone:             'the phone number is not valid',
        closed:               'that time is outside the branch opening hours',
        badaddon:             'the add-on needs a description and an amount between 0 and ' + ADDON_MAX.toLocaleString(CFG.locale.numberLocale),
        baddiscount:          'discount amount exceeds the booking total, or reason is too long (80 chars max)',
        th2_wrong_branch:     '2nd therapist does not belong to this branch',
        th2_busy:             '2nd therapist is already booked at that time',
        th1_busy_as_secondary:'primary therapist is already a secondary on another booking at that time'
    })[code] || ('unexpected result: ' + code);
}
async function dvAddBooking(btn) {
    const locId = aLocId();
    if (!locId || locId === 'all') { alert('Please select a specific branch from the top dropdown before adding a booking.'); return; }
    const loc   = LOCATIONS.find(l => l.id === locId);
    const [sid, durStr, priceStr] = document.getElementById('aSrv').value.split('|');
    const srv   = menuFor(locId).find(s => s.id === sid);
    const duration = Number(durStr), price = Number(priceStr);
    if (!srv) { alert('Choose a treatment first (this branch may have no active treatments).'); return; }
    /* Always use today's real calendar date for new bookings. */
    const date  = ymdLocal(new Date());
    const start = textToMins(document.getElementById('aTime').value);
    const name  = document.getElementById('aName').value.trim();
    const rawPhone = document.getElementById('aPhone').value.trim();
    const phone = rawPhone.toUpperCase() === 'NA' ? 'NA' : cleanPhone(rawPhone);
    const clientCode = document.getElementById('aClientCode').value.trim() || null;
    const therapistRequested = document.getElementById('aTherapistRequested').checked;
    const source= document.getElementById('aSource').value;
    /* Combine J. Notes and P. Additional Notes into a single notes string (no schema change needed). */
    const notesRaw  = document.getElementById('aNotes').value.trim();
    const addlRaw   = document.getElementById('aAdditionalNotes').value.trim();
    const baseNotes = [notesRaw, addlRaw].filter(Boolean).join(' | ') || 'None';
    const therId  = document.getElementById('aTher').value || null;
    const ther    = (TH.cands || []).find(c => c.id === therId);
    const ther2Id = document.getElementById('aTher2').value || null;
    const payMethod = document.getElementById('aPayMethod').value || 'pending';
    const addonText = FEATURES.addons ? document.getElementById('aAddon').value.trim() : '';
    const addonAmt  = FEATURES.addons ? Math.round(Number(document.getElementById('aAddonAmt').value) || 0) : 0;
    const discText  = document.getElementById('aDiscText').value.trim();
    const discAmt   = Math.round(Number(document.getElementById('aDiscAmt').value) || 0);
    // Membership ID from the hidden field populated by the lookup
    const membershipId = document.getElementById('aMembershipId') ? document.getElementById('aMembershipId').value || null : null;

    if (name.length < 2) { alert('Enter the guest name.'); return; }
    // Allow NA as phone (only if 4-digit client code is set)
    if (phone === 'NA') {
        if (!clientCode || !/^\d{4}$/.test(clientCode)) { alert('Enter a 4-digit Client ID when phone is NA.'); return; }
    } else if (!PHONE_RE.test(phone)) { alert(CFG.locale.phoneErrorStaff); return; }
    if (start === null) { alert('Enter a start time.'); return; }
    if (start < openOf(locId)) { alert('We open at ' + minsToText(openOf(locId)) + '. Pick a later start.'); return; }
    if (start + duration > closeOf(locId)) { alert('That session would run past ' + minsToText(closeOf(locId)) + '.'); return; }
    if (addonAmt < 0 || addonAmt > ADDON_MAX) { alert('Add-on amount must be between 0 and ' + ADDON_MAX.toLocaleString(CFG.locale.numberLocale) + '.'); return; }
    if (addonAmt > 0 && !addonText) { alert('Describe the add-on, or clear the amount.'); return; }
    if (discAmt < 0) { alert('Discount amount cannot be negative.'); return; }
    if (discText.length > 80) { alert('Discount reason must be 80 characters or less.'); return; }

    /* FIX #4: resolve split payment — appends [[SP:...]] tag to notes */
    const net = Math.max(0, price + addonAmt - discAmt);
    const splitPayload = aGetSplitPayload(net, payMethod);
    if (splitPayload && splitPayload.err) { alert(splitPayload.err); return; }
    const finalPayMethod = (splitPayload && splitPayload.dominant) || payMethod;
    const notes = baseNotes + (splitPayload ? splitPayload.noteTag : '');

    btn.disabled = true; btn.innerText = 'Saving…';
    let ref = CFG.brand.refPrefix + Math.floor(100000 + Math.random() * 900000);
    let newId = null, hardError = null, full = false;

    /* Staff bookings start WITHOUT a room: pick one afterwards with the room selector. The database refuses
       to overbook the branch. v2: the database picks the reference and takes the price from the menu. */
    if (V2) {
        const { data, error } = await sb.rpc('staff_create_booking', {
            p_branch: locId, p_service: srv.id, p_duration: duration, p_date: date, p_start: start,
            p_name: name, p_phone: phone, p_notes: notes, p_source: source,
            p_addon_text: addonText || null, p_addon_amt: addonAmt,
            p_payment_method: finalPayMethod,
            p_discount_text: discText || null, p_discount_amt: discAmt,
            p_therapist_id_2: ther2Id || null,
            p_therapist_requested: therapistRequested,
            p_membership_id: membershipId || null,
            p_client_code: clientCode || null
        });
        if (error) hardError = error.message;
        else if (data.status === 'ok') { newId = data.id; ref = data.ref; }
        else if (data.status === 'full') full = true;
        else hardError = staffBookingReason(data.status);
    } else {
        const who = (await sb.auth.getUser()).data.user?.email || 'staff';
        const ins = await sb.from('bookings').insert({
            kind: 'booking', status: 'confirmed', ref: ref,
            loc_id: locId, loc_name: loc.name,
            service_id: srv.id, service_name: srv.name + ' (' + duration + ' Mins)',
            duration: duration, price: price,
            date: date, start_min: start, end_min: start + duration,
            name: name, phone: phone, notes: notes, source: source,
            addon_text: addonText || null, addon_amt: addonAmt,
            created_by: who
        }).select('id').single();
        if (ins.error) { if (String(ins.error.message).includes('CENTRE_FULL')) full = true; else hardError = ins.error.message; }
        else newId = ins.data.id;
    }

    btn.disabled = false; btn.innerText = '+ Add Booking';
    if (hardError) { alert('Could not save: ' + hardError); return; }
    if (full || !newId) { alert('The ' + CFG.labels.branchWord + ' is fully booked at that time. Pick another slot.'); return; }

    let msg = 'Booked. Ref ' + ref;
    if (therId) {
        const { data, error } = await sb.rpc('assign_therapist', {
            p_booking_id: newId, p_therapist_id: therId, p_slot: 'primary',
            p_therapist_requested: therapistRequested
        });
        if (error)          msg += '\n\n⚠️ Saved, but therapist not assigned: ' + error.message;
        else if (data === 'ok') msg += '\nTherapist: ' + (ther ? ther.name : '');
        else                msg += '\n\n⚠️ Saved WITHOUT a therapist — ' + thReason(data) + '\nAssign someone else from the list below.';
    }
    alert(msg);

    document.getElementById('aName').value     = '';
    document.getElementById('aPhone').value    = '';
    document.getElementById('aClientCode').value = '';
    document.getElementById('aTherapistRequested').checked = false;
    document.getElementById('aNotes').value    = '';
    document.getElementById('aAdditionalNotes').value = '';
    document.getElementById('aAddon').value    = '';
    document.getElementById('aAddonAmt').value = '';
    document.getElementById('aDiscText').value = '';
    document.getElementById('aDiscAmt').value  = '';
    document.getElementById('aPayMethod').value= 'pending';
    aSplitReset();
    document.getElementById('aMembershipRow').classList.add('hidden');
    document.getElementById('aGstPreview').classList.add('hidden');
    document.getElementById('aClientCard').classList.add('hidden');
    if (document.getElementById('aMembershipId')) document.getElementById('aMembershipId').value = '';
    document.getElementById('dvDate').value    = date;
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
            : c === 'therapist_2'   ? (r.therapist_id_2 ? (TH.roster.find(x => x.therapist_id === r.therapist_id_2)?.name || r.therapist_id_2) : '')
            : c === 'notes'         ? stripSplitNote(r.notes)
            : r[c])).join(',');
    }).join('\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([cols.join(',') + '\n' + body], { type: 'text/csv;charset=utf-8;' }));
    link.download = CFG.brand.csvFilePrefix + DV.branch + '_' + DV.date + '.csv';
    document.body.appendChild(link); link.click(); link.remove();
}

/* ============================================================
   13. THERAPIST ATTENDANCE + AUTOMATIC ALLOCATION
   ============================================================ */
/* TH_MAX comes from the tenant config block at the top of this file. */
let TH = { date: null, loc: null, roster: [], bookings: [], cands: [] };
let aTherTimer = null;

function thShowAdd() { document.getElementById('thAdd').classList.toggle('hidden'); }
const aTherRefresh = () => { clearTimeout(aTherTimer); aTherTimer = setTimeout(aFillTherapists, 350); };

function thReason(code) {
    return ({
        busy:           'she already has an overlapping booking',
        on_leave:       'she is marked on leave for that date',
        not_arrived:    'she has not arrived by that time',
        shift_ended:    'that session runs past her shift end',
        not_registered: 'she is not on the roster for that ' + CFG.labels.branchWord + ' and date',
        no_booking:     'the booking could not be found'
    })[code] || ('unexpected result: ' + code);
}

function thInit() {
    document.getElementById('tLoc').innerHTML =
        LOCATIONS.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('');
    document.getElementById('tLoc').onchange = thLoadDir;
    document.getElementById('tArr').value = pad2(Math.floor(RULES.openMin / 60)) + ':' + pad2(RULES.openMin % 60);
    setInterval(() => {
        if (!document.getElementById('dvModal').classList.contains('hidden')) thRenderGrid();
    }, 60000);
}

async function thLoadDir() {
    const loc = document.getElementById('tLoc').value;
    const { data } = await sb.from('therapists').select('name').eq('loc_id', loc).eq('active', true).order('name');
    document.getElementById('tDir').innerHTML = (data || []).map(d => `<option value="${esc(d.name)}"></option>`).join('');
}

async function thLoad() {
    TH.date = DV.date; TH.loc = DV.branch;
    const box = document.getElementById('thGrid');
    const cnt = document.getElementById('thCount');

    if (DV.branch === 'all') {
        TH.roster = [];
        cnt.innerText = '';
        box.innerHTML = '<div class="p-4 text-center text-sand-800">Pick a single ' + CFG.labels.branchWord + ' above to see and manage its therapist roster.</div>';
        return;
    }
    box.innerHTML = '<div class="p-4 text-sand-800">Loading roster…</div>';

    const { data, error } = await sb.from('therapist_days')
        .select('id,therapist_id,arrival_min,shift_end_min,on_leave,seq,therapists(name)')
        .eq('loc_id', DV.branch).eq('date', DV.date);

    if (error) { box.innerHTML = '<div class="p-4 text-red-700">Could not load roster: ' + esc(error.message) + '</div>'; return; }

    let roster = (data || [])
        .map(r => ({ ...r, name: r.therapists ? r.therapists.name : '—' }))
        .sort((a, b) => (a.arrival_min ?? 9999) - (b.arrival_min ?? 9999) || (a.seq || 0) - (b.seq || 0));

    /* DAILY AUTO-ROLLOVER: if today's roster is empty, copy from most recent previous date */
    const isToday = DV.date === ymdLocal(new Date());
    if (isToday && roster.length === 0) {
        const { data: prevData } = await sb.from('therapist_days')
            .select('therapist_id,therapists(name,active)')
            .eq('loc_id', DV.branch)
            .lt('date', DV.date)
            .order('date', { ascending: false })
            .limit(50);
        if (prevData && prevData.length) {
            /* Collect unique therapist_ids from most recent date that had entries */
            const uniqueMap = new Map();
            for (const r of prevData) {
                if (r.therapists && r.therapists.active !== false && !uniqueMap.has(r.therapist_id)) {
                    uniqueMap.set(r.therapist_id, r.therapists.name || '—');
                }
            }
            if (uniqueMap.size) {
                const inserts = [...uniqueMap.entries()].map(([tid, name]) => ({
                    therapist_id: tid, loc_id: DV.branch, date: DV.date,
                    arrival_min: null, shift_end_min: null
                }));
                const { data: inserted } = await sb.from('therapist_days')
                    .insert(inserts)
                    .select('id,therapist_id,arrival_min,shift_end_min,on_leave,seq,therapists(name)');
                roster = (inserted || [])
                    .map(r => ({ ...r, name: r.therapists ? r.therapists.name : '—' }));
            }
        }
    }

    TH.roster = roster;
    TH.bookings = DV.rows.filter(b => b.status === 'confirmed' && (b.therapist_id || b.therapist_id_2));

    document.getElementById('tLoc').value = DV.branch;
    thLoadDir();
    thRenderGrid();
}

function thStatus(r) {
    const isToday = TH.date === ymdLocal(new Date());
    const n = nowMins();
    const ended = r.shift_end_min !== null;
    if (r.on_leave) return { label: 'On Leave', cls: 'bg-sand-100 text-sand-800', sub: '' };
    if (ended && (!isToday || n >= r.shift_end_min))
        return { label: 'On Leave', cls: 'bg-sand-100 text-sand-800', sub: 'shift ended ' + minsToText(r.shift_end_min) };
    /* Blank arrival_min (null) = not yet arrived / off duty — excluded from auto-assign */
    if (r.arrival_min === null || r.arrival_min === undefined)
        return { label: 'Not Arrived / Off Duty', cls: 'bg-sand-200 text-sand-900', sub: 'enter arrival time to activate' };
    if (!isToday) return { label: 'Available', cls: 'bg-emerald-100 text-emerald-800', sub: 'scheduled' };
    if (n < r.arrival_min) return { label: 'Not Arrived', cls: 'bg-amber-100 text-amber-800', sub: 'due ' + minsToText(r.arrival_min) };
    const live = TH.bookings.find(b => (b.therapist_id === r.therapist_id || b.therapist_id_2 === r.therapist_id) && b.start_min <= n && b.end_min > n);
    if (live) return { label: 'Busy / In Session', cls: 'bg-rose-100 text-rose-800', sub: 'till ' + minsToText(live.end_min) };
    return { label: 'Available', cls: 'bg-emerald-100 text-emerald-800', sub: 'on duty' };
}

function thRenderGrid() {
    const box = document.getElementById('thGrid');
    const cnt = document.getElementById('thCount');
    if (TH.loc === 'all') return;
    cnt.innerText = TH.roster.length + ' of ' + TH_MAX + ' registered';

    if (!TH.roster.length) {
        box.innerHTML = '<div class="p-4 text-center text-sand-800">No therapists on the roster for this date. Use <strong>+ Add Therapist</strong>.</div>';
        return;
    }
    const rows = TH.roster.map(r => {
        const s = thStatus(r);
        const next = TH.bookings.filter(b => b.therapist_id === r.therapist_id || b.therapist_id_2 === r.therapist_id).length;
        const endCell = r.shift_end_min === null
            ? '<span class="text-sand-800">on duty</span>' +
              '<button onclick="thEndShift(\'' + r.id + '\')" class="ml-1.5 px-2 py-0.5 rounded bg-brand-100 text-brand-800 font-semibold">End shift</button>'
            : '<span class="font-semibold">' + minsToText(r.shift_end_min) + '</span>' +
              '<button onclick="thReopen(\'' + r.id + '\')" class="ml-1.5 underline text-sand-800">reopen</button>';
        /* FIX #6: editable arrival time input — blank when arrival_min is null */
        const arrHHMM = (r.arrival_min !== null && r.arrival_min !== undefined)
            ? pad2(Math.floor(r.arrival_min / 60)) + ':' + pad2(r.arrival_min % 60)
            : '';
        return '<tr class="border-t border-sand-100">' +
            '<td class="px-2 py-2 font-bold text-brand-900 whitespace-nowrap">' + esc(r.name) +
                '<span class="font-normal text-sand-800"> · ' + next + ' today</span></td>' +
            '<td class="px-2 py-2 whitespace-nowrap">' +
                '<input type="time" step="300" value="' + arrHHMM + '" ' +
                    'onchange="thUpdateArrival(\'' + r.id + '\',this.value,this)" ' +
                    'class="p-1.5 border border-sand-200 rounded-lg text-xs w-24" title="Edit arrival time"></td>' +
            '<td class="px-2 py-2 whitespace-nowrap">' + endCell + '</td>' +
            '<td class="px-2 py-2 whitespace-nowrap">' +
                '<span class="px-2 py-0.5 rounded-full font-semibold ' + s.cls + '">' + s.label + '</span>' +
                (s.sub ? '<span class="text-sand-800 ml-1">' + esc(s.sub) + '</span>' : '') +
                '<button onclick="thLeave(\'' + r.id + '\',' + (r.on_leave ? 'false' : 'true') + ')" class="ml-2 underline text-sand-800">' + (r.on_leave ? 'back on duty' : 'mark on leave') + '</button>' +
                '<button onclick="thRemove(\'' + r.id + '\',\'' + esc(r.name) + '\')" class="ml-2 underline text-sand-800">remove</button>' +
            '</td></tr>';
    }).join('');

    box.innerHTML = '<table class="border-collapse w-full min-w-max">' +
        '<thead><tr class="bg-sand-100 text-left text-sand-800">' +
        '<th class="px-2 py-1.5">Therapist</th>' +
        '<th class="px-2 py-1.5">Arrival Time <span class="font-normal text-[10px]">(editable)</span></th>' +
        '<th class="px-2 py-1.5">Shift End Time</th><th class="px-2 py-1.5">Status</th>' +
        '</tr></thead><tbody>' + rows + '</tbody></table>';
}

/* FIX #6: inline arrival time update from roster grid */
async function thUpdateArrival(dayId, timeVal, inputEl) {
    const newMin = textToMins(timeVal);
    if (newMin === null) { alert('Enter a valid time.'); return; }
    inputEl.disabled = true;
    const { error } = await sb.from('therapist_days').update({ arrival_min: newMin }).eq('id', dayId);
    inputEl.disabled = false;
    if (error) { alert('Could not update arrival time: ' + error.message); return; }
    /* Patch in-memory roster so thStatus() reflects new arrival immediately */
    const r = TH.roster.find(x => x.id === dayId);
    if (r) r.arrival_min = newMin;
    aTherRefresh();
}

async function thSave(btn) {
    const locId = document.getElementById('tLoc').value;
    const date  = document.getElementById('dvDate').value;
    const name  = document.getElementById('tName').value.trim().replace(/\s+/g, ' ');
    const arr   = textToMins(document.getElementById('tArr').value);

    if (name.length < 2) { alert('Enter the therapist name.'); return; }
    if (arr === null) { alert('Enter the arrival time.'); return; }

    btn.disabled = true; btn.innerText = 'Saving…';
    let tid = null;
    const found = await sb.from('therapists').select('id').eq('loc_id', locId).ilike('name', name).limit(1);
    if (found.data && found.data.length) tid = found.data[0].id;
    else {
        const ins = await sb.from('therapists').insert({ loc_id: locId, name: name }).select('id').single();
        if (ins.error) { btn.disabled = false; btn.innerText = 'Save therapist'; alert('Could not save: ' + ins.error.message); return; }
        tid = ins.data.id;
    }

    const { error } = await sb.from('therapist_days').insert({
    therapist_id: tid, loc_id: locId, date: date, arrival_min: arr, shift_end_min: null
    });
    btn.disabled = false; btn.innerText = 'Save therapist';

    if (error) {
        alert(error.code === '23505'
            ? name + ' is already on the roster for ' + date + '.'
            : 'Could not save: ' + error.message);
        return;
    }
    document.getElementById('tName').value = '';
    document.getElementById('dvBranch').value = locId;
    dvLoad(); aTherRefresh();
}

async function thLeave(dayId, val) {
    const r = TH.roster.find(x => x.id === dayId); if (!r) return;
    if (val && TH.bookings.some(b => b.therapist_id === r.therapist_id)) {
        if (!confirm(r.name + ' already has bookings today. Mark her on leave anyway? Those bookings stay assigned — reassign them from the list below.')) return;
    }
    const { error } = await sb.from('therapist_days').update({ on_leave: val }).eq('id', dayId);
    if (error) { alert('Could not update: ' + error.message); return; }
    dvLoad(); aTherRefresh();
}

async function thRemove(dayId, name) {
    if (!confirm('Remove ' + name + " from this date's roster?")) return;
    const { error } = await sb.from('therapist_days').delete().eq('id', dayId);
    if (error) { alert('Could not remove: ' + error.message); return; }
    dvLoad(); aTherRefresh();
}

async function thEndShift(dayId) {
    const r = TH.roster.find(x => x.id === dayId); if (!r) return;
    const nowTxt = minsToText(nowMins());

    if (!confirm('END SHIFT — ' + r.name + '\n\nLog her shift end at about ' + nowTxt +
                 '?\n\nShe will not be offered for any booking after that time today.\n\nClick OK only if she has actually left.')) return;

    let res = await sb.rpc('end_shift', { p_day_id: dayId, p_force: false });
    if (res.error) { alert('Could not end shift: ' + res.error.message); return; }

    if (String(res.data).startsWith('has_sessions:')) {
        const n = String(res.data).split(':')[1];
        if (!confirm('⚠️ ' + r.name + ' still has ' + n + ' session(s) running now or booked later today.\n\n' +
                     'Ending her shift will NOT cancel them — they stay assigned to her and must be reassigned from the booking list.\n\n' +
                     'End her shift anyway?')) return;
        res = await sb.rpc('end_shift', { p_day_id: dayId, p_force: true });
        if (res.error) { alert('Could not end shift: ' + res.error.message); return; }
    }

    const code = String(res.data);
    if (code.startsWith('ok:')) alert(r.name + "'s shift ended at " + minsToText(Number(code.split(':')[1])) + '.');
    else if (code === 'not_today')      alert('Shift end can only be logged on the actual day. Switch the date to today.');
    else if (code === 'before_arrival') alert('The current time is before her arrival time. Remove her from the roster instead.');
    else if (code === 'not_found')      alert('That roster entry no longer exists.');
    else                                alert('Unexpected result: ' + code);

    dvLoad(); aTherRefresh();
}

async function thReopen(dayId) {
    const r = TH.roster.find(x => x.id === dayId); if (!r) return;
    if (!confirm('Reopen ' + r.name + "'s shift?\n\nThe logged end time of " + minsToText(r.shift_end_min) +
                 ' will be cleared and she becomes available for bookings again.')) return;
    const { error } = await sb.from('therapist_days').update({ shift_end_min: null }).eq('id', dayId);
    if (error) { alert('Could not reopen: ' + error.message); return; }
    dvLoad(); aTherRefresh();
}

/* ---- eligibility for one specific appointment interval ---- */
/* FIX #7: now also fetches completed booking counts for smart auto-assign */
async function thCandidates(locId, date, start, dur) {
    const end = start + dur;
    const [rosterRes, bkRes, doneRes] = await Promise.all([
        sb.from('therapist_days')
          .select('therapist_id,arrival_min,shift_end_min,on_leave,seq,therapists(name)')
          .eq('loc_id', locId).eq('date', date),
        sb.from('bookings')
          .select('therapist_id,therapist_id_2,start_min,end_min')
          .eq('loc_id', locId).eq('date', date).eq('kind', 'booking')
          .eq('status', 'confirmed').not('therapist_id', 'is', null),
        /* Count all non-cancelled sessions today (confirmed+completed+ended) for load-balancing */
        sb.from('bookings')
          .select('therapist_id,therapist_id_2')
          .eq('loc_id', locId).eq('date', date).eq('kind', 'booking')
          .in('status', ['confirmed', 'completed', 'ended'])
    ]);
    const bk   = bkRes.data  || [];
    const done = doneRes.data || [];
    /* Total today sessions per therapist (primary OR secondary) */
    const countDone = tid => done.filter(b => b.therapist_id === tid || b.therapist_id_2 === tid).length;
    return (rosterRes.data || []).map(r => {
        let why = '';
        /* Therapists with null arrival_min are not yet active — exclude from auto-assign */
        if (r.arrival_min === null || r.arrival_min === undefined) why = 'not arrived / off duty';
        else if (r.on_leave)                 why = 'on leave';
        else if (start < r.arrival_min) why = 'arrives ' + minsToText(r.arrival_min);
        else if (r.shift_end_min !== null && end > r.shift_end_min) why = 'shift ended ' + minsToText(r.shift_end_min);
        else {
            const clash = bk.find(b => (b.therapist_id === r.therapist_id || b.therapist_id_2 === r.therapist_id) && b.start_min < end && b.end_min > start);
            if (clash) why = 'busy ' + minsToText(clash.start_min) + '–' + minsToText(clash.end_min);
        }
        return { id: r.therapist_id, name: r.therapists ? r.therapists.name : '—',
                 arrival: r.arrival_min ?? 9999, seq: r.seq || 0, done: countDone(r.therapist_id), ok: !why, why: why };
    }).sort((a, b) => a.arrival - b.arrival || a.seq - b.seq);
}

/* ---- 2nd therapist dropdown for the walk-in form ---- */
let aTher2Timer = null;
const aTher2Refresh = () => { clearTimeout(aTher2Timer); aTher2Timer = setTimeout(aFillTherapists2, 350); };

async function aFillTherapists2() {
    const sel  = document.getElementById('aTher2');
    const note = document.getElementById('aTher2Note');
    if (!sel) return;
    const locId = aLocId();
    const date  = document.getElementById('aDate').value;
    const start = textToMins(document.getElementById('aTime').value);
    const dur   = Number((document.getElementById('aSrv').value || '').split('|')[1]) || 60;
    const th1   = document.getElementById('aTher').value;

    if (!locId || !date || start === null) {
        sel.innerHTML = '<option value="">— No 2nd therapist —</option>';
        note.innerHTML = '&nbsp;'; return;
    }
    sel.innerHTML = '<option value="">Checking…</option>';
    const cands = await thCandidates(locId, date, start, dur);
    // exclude whoever is already picked as therapist 1
    const eligible = cands.filter(c => c.id !== th1);
    const free = eligible.filter(c => c.ok);

    sel.innerHTML = '<option value="">— No 2nd therapist —</option>' +
        eligible.map(c => `<option value="${c.id}"${c.ok ? '' : ' disabled'}>${esc(c.name)} · ${minsToText(c.arrival)}${c.ok ? '' : ' — ' + esc(c.why)}</option>`).join('');

    if (free.length) {
        note.innerText = free.length + ' therapist(s) available as 2nd.';
        note.className = 'text-[11px] text-emerald-700 mt-1';
    } else {
        note.innerText = eligible.length ? 'No 2nd therapist free for this slot.' : 'No other therapists on roster.';
        note.className = 'text-[11px] text-sand-800 mt-1';
    }
}

/* ---- auto-preselect the next therapist: fewest completions today, tie-break earliest arrival ---- */
/* FIX #7 */
async function aFillTherapists() {
    const sel  = document.getElementById('aTher');
    const note = document.getElementById('aTherNote');
    if (!sel) return;
    const locId = aLocId();
    const date  = document.getElementById('aDate').value;
    const start = textToMins(document.getElementById('aTime').value);
    const dur   = Number((document.getElementById('aSrv').value || '').split('|')[1]) || 60;

    if (!locId || !date || start === null) {
        sel.innerHTML = '<option value="">— No therapist —</option>';
        note.innerHTML = '&nbsp;'; return;
    }
    sel.innerHTML = '<option value="">Checking…</option>';
    TH.cands = await thCandidates(locId, date, start, dur);
    /* FIX #7: sort free candidates by fewest completed sessions today, then earliest arrival */
    const free = TH.cands.filter(c => c.ok)
        .slice().sort((a, b) => (a.done - b.done) || (a.arrival - b.arrival));

    sel.innerHTML = '<option value="">— No therapist —</option>' +
        TH.cands.map(c => '<option value="' + c.id + '"' + (c.ok ? '' : ' disabled') + '>' +
            esc(c.name) + ' · ' + minsToText(c.arrival) + (c.ok ? ' (' + c.done + ' done)' : ' — ' + esc(c.why)) + '</option>').join('');

    if (free.length) {
        sel.value = free[0].id;
        note.innerText = 'Auto-assigned: ' + free[0].name + ' (' + free[0].done + ' done today, arrived ' + minsToText(free[0].arrival) + '). Change if guest requested someone.';
        note.className = 'text-[11px] text-emerald-700 font-semibold mt-1';
    } else {
        note.innerText = TH.cands.length
            ? 'No therapist is free for ' + minsToText(start) + '–' + minsToText(start + dur) + '.'
            : 'No therapists on the roster for this ' + CFG.labels.branchWord + ' and date.';
        note.className = 'text-[11px] text-rose-700 font-semibold mt-1';
    }
}

/* ---- assign or change the therapist on an existing booking ---- */
async function dvAssign(id) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const cands = await thCandidates(b.loc_id, b.date, b.start_min, b.duration);
    if (!cands.length) { alert('No therapists are on the roster for ' + b.loc_name + ' on ' + b.date + '.'); return; }

    const list = cands.map((c, i) => (i + 1) + '. ' + c.name + ' (' + minsToText(c.arrival) + ') — ' + (c.ok ? 'FREE' : c.why)).join('\n');
    const pick = prompt('Assign a therapist to ' + b.name + ', ' + minsToText(b.start_min) + '–' + minsToText(b.end_min) +
                        '\n\n' + list + '\n\nType the number, or 0 to unassign:');
    if (pick === null) return;
    const idx = Number(pick);
    if (!Number.isInteger(idx) || idx < 0 || idx > cands.length) { alert('That is not a valid number.'); return; }
    const t = idx === 0 ? null : cands[idx - 1];

    const { data, error } = await sb.rpc('assign_therapist', { p_booking_id: id, p_therapist_id: t ? t.id : null, p_slot: 'primary' });
    if (error) { alert('Could not assign: ' + error.message); return; }
    if (data !== 'ok') { alert('Not assigned — ' + thReason(data) + '.'); return; }
    dvLoad();
}

/* ---- assign or change the 2nd therapist on an existing booking ---- */
async function dvAssign2(id) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const cands = await thCandidates(b.loc_id, b.date, b.start_min, b.duration);
    // exclude primary therapist
    const eligible = cands.filter(c => c.id !== b.therapist_id);
    if (!eligible.length) { alert('No other therapists are on the roster for ' + b.loc_name + ' on ' + b.date + '.'); return; }

    const list = eligible.map((c, i) => (i + 1) + '. ' + c.name + ' (' + minsToText(c.arrival) + ') — ' + (c.ok ? 'FREE' : c.why)).join('\n');
    const pick = prompt('Assign a 2nd therapist to ' + b.name + ', ' + minsToText(b.start_min) + '–' + minsToText(b.end_min) +
                        '\n\n' + list + '\n\nType the number, or 0 to remove 2nd therapist:');
    if (pick === null) return;
    const idx = Number(pick);
    if (!Number.isInteger(idx) || idx < 0 || idx > eligible.length) { alert('That is not a valid number.'); return; }
    const t = idx === 0 ? null : eligible[idx - 1];

    const { data, error } = await sb.rpc('assign_therapist', { p_booking_id: id, p_therapist_id: t ? t.id : null, p_slot: 'secondary' });
    if (error) { alert('Could not assign: ' + error.message); return; }
    if (data !== 'ok') { alert('Not assigned — ' + thReason(data) + '.'); return; }
    dvLoad();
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

    /* Feature 3: detect if booking already has a collected payment less than new price */
    const oldNet = (b.price || 0) + (b.addon_amt || 0) - (b.discount_amt || 0);
    const newNet = price + (b.addon_amt || 0) - (b.discount_amt || 0);
    const existingPaid = parsePaidFromNotes(b.notes);
    const alreadyPaid  = existingPaid ? existingPaid.amt
                       : (b.payment_method && b.payment_method !== 'pending' && !parseSplitFromNotes(b.notes)) ? oldNet
                       : parseSplitFromNotes(b.notes) ? parseSplitFromNotes(b.notes).reduce((s, p) => s + p.amt, 0) : 0;
    const isUpgrade    = price > b.price && alreadyPaid > 0 && alreadyPaid < newNet;

    let confirmMsg = 'CHANGE SESSION — ' + b.name + '\n\n' +
                     'From: ' + b.duration + ' min · ' + money(b.price) + '  (ends ' + minsToText(b.end_min) + ')\n' +
                     'To:   ' + dur + ' min · ' + money(price) + '  (ends ' + minsToText(b.start_min + dur) + ')\n\n' +
                     'Revenue changes by ' + money(price - b.price) + '.';
    if (isUpgrade) {
        const bal = newNet - alreadyPaid;
        confirmMsg += '\n\nGuest already paid ' + money(alreadyPaid) + '. Balance due: ' + money(bal) + '.\nThis will be shown as PENDING in the billing row.';
    }
    if (!confirm(confirmMsg + ' OK to save?')) return;

    const { data, error } = await sb.rpc('adjust_session', { p_booking_id: id, p_duration: dur, p_price: price });
    if (error) { alert('Could not save: ' + error.message); return; }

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

    /* Feature 3: if upgrading and prior payment was collected, write [[PAID:amt:mode]] */
    if (isUpgrade && !existingPaid) {
        const paidMode = parseSplitFromNotes(b.notes) ? 'split' : (b.payment_method || 'cash');
        const cleanedNotes = stripAllMeta(b.notes || '');
        const spTag = parseSplitFromNotes(b.notes) ? (' ' + b.notes.match(/\[\[SP:[^\]]+\]\]/)[0]) : '';
        const newNotes = cleanedNotes + spTag + buildPaidTag(alreadyPaid, paidMode);
        await sb.from('bookings').update({ notes: newNotes, payment_method: 'pending' }).eq('id', id);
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
    if (error) { alert('Could not save: ' + error.message); return; }
    const rsMsg = { no_change: 'Nothing changed.', not_confirmed: 'Only confirmed bookings can be rescheduled.',
        invalid: 'That treatment is not on this branch\'s menu.', closed: 'That time is outside the branch opening hours.',
        therapist_busy: 'The primary therapist has another booking at that time.',
        th2_busy: 'The 2nd therapist has another booking at that time.',
        room_busy: 'The room is busy at the new time.',
        centre_full: 'The ' + CFG.labels.branchWord + ' is fully booked at the new time.',
        no_booking: 'Booking not found or not yours to change.' }[data];
    if (rsMsg) alert(rsMsg);
    else if (data !== 'ok') alert('Unexpected result: ' + data);
    dvLoad();
}

/* ============================================================
   16. BILLING / PAYMENT EDITOR (update_booking_billing)
   ============================================================ */
function dvBillingToggle(id, btn) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    /* In the Excel table layout, panels inject into the bk-panels-{id} <td> */
    const panelTd = document.querySelector('#bk-panels-' + id + ' td');
    const open = panelTd ? panelTd.querySelector('.billing-panel') : null;
    if (open) { const same = open.dataset.id === id; open.remove(); if (same) return; }

    const pmLabels = { pending: 'Pending', cash: 'Cash', upi: 'UPI', upi2: 'UPI 2', card: 'Card', membership: 'Membership / GC' };
    const pmOpts = ['pending','cash','upi','upi2','card','membership'].map(pm =>
        '<option value="' + pm + '"' + ((b.payment_method || 'pending') === pm ? ' selected' : '') + '>' + (pmLabels[pm] || pm) + '</option>'
    ).join('');
    /* FIX #4: detect existing split payment to pre-fill */
    const existingSplit = parseSplitFromNotes(b.notes);
    const splitPm2 = existingSplit ? existingSplit[1].mode : 'cash';
    const splitA1  = existingSplit ? existingSplit[0].amt  : '';
    /* Feature 3: detect partial payment — pre-fill balance */
    const paidInfo = parsePaidFromNotes(b.notes);
    const netTotal = (b.price || 0) + (b.addon_amt || 0) - (b.discount_amt || 0);
    const balanceDue = paidInfo ? Math.max(0, netTotal - paidInfo.amt) : 0;
    const partialBanner = paidInfo
        ? '<div class="text-[11px] bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 text-amber-900 font-semibold">' +
          'Previously collected: <strong>' + money(paidInfo.amt) + '</strong> (' + esc(paidInfo.mode) + '). ' +
          'Collecting remaining: <strong>' + money(balanceDue) + '</strong>.</div>'
        : '';

    const curMid = b.membership_id || '';
    const pmOptsSplit = ['cash','upi','upi2','card','membership'].map(pm =>
        '<option value="' + pm + '"' + (splitPm2 === pm ? ' selected' : '') + '>' + (pmLabels[pm] || pm) + '</option>'
    ).join('');
    const panelHtml = '<div class="billing-panel p-2.5 bg-teal-50 border border-teal-200 rounded-lg space-y-2" data-id="' + id + '">' +
        '<div class="text-[11px] text-sand-800 font-semibold">Billing / Payment — ' + esc(b.name) + '</div>' +
        partialBanner +
        '<div class="grid sm:grid-cols-2 gap-2 text-xs">' +
        '<div class="space-y-1">' +
        '<select id="bl-pm-' + id + '" onchange="blMembershipRowToggle(\'' + id + '\'); blGstRefresh(\'' + id + '\')" class="w-full p-2 border border-sand-200 rounded-lg">' + pmOpts + '</select>' +
        '<label class="flex items-center gap-1.5 text-[11px] font-semibold text-violet-800 cursor-pointer">' +
        '<input type="checkbox" id="bl-split-' + id + '"' + (existingSplit ? ' checked' : '') + ' onchange="blSplitToggle(\'' + id + '\'); blGstRefresh(\'' + id + '\')"> + Split payment</label>' +
        '<div id="bl-splitrow-' + id + '" class="' + (existingSplit ? '' : 'hidden') + ' space-y-1 text-[11px]">' +
        '<div class="flex gap-1 items-center">Mode 1: ' + esc(CFG.locale.currencySymbol) +
        '<input id="bl-sa1-' + id + '" type="number" min="1" step="1" value="' + splitA1 + '" inputmode="numeric" placeholder="Amt 1" oninput="blSplitCalc2(\'' + id + '\'); blGstRefresh(\'' + id + '\')" class="flex-1 p-1 border border-sand-200 rounded text-[11px]"></div>' +
        '<div class="flex gap-1 items-center">Mode 2: <select id="bl-sm2-' + id + '" onchange="blGstRefresh(\'' + id + '\')" class="flex-1 p-1 border border-sand-200 rounded text-[11px]">' + pmOptsSplit + '</select>' +
        '<span id="bl-sa2lbl-' + id + '" class="text-[10px] text-sand-800 whitespace-nowrap"></span></div>' +
        '</div>' +
        '</div>' +
        '<div id="bl-gst-' + id + '" class="text-[11px] text-emerald-800 font-semibold self-center px-1"></div>' +
        '<input id="bl-addon-' + id + '" maxlength="80" value="' + esc(b.addon_text || '') + '" placeholder="Add-on description" class="p-2 border border-sand-200 rounded-lg">' +
        '<input id="bl-addonamt-' + id + '" type="number" min="0" max="100000" step="1" inputmode="numeric" value="' + (b.addon_amt || 0) + '" placeholder="Add-on ' + esc(CFG.locale.currencySymbol) + '" class="p-2 border border-sand-200 rounded-lg">' +
        '<input id="bl-disc-' + id + '" maxlength="80" value="' + esc(b.discount_text || '') + '" placeholder="Discount reason" class="p-2 border border-sand-200 rounded-lg">' +
        '<input id="bl-discamt-' + id + '" type="number" min="0" max="100000" step="1" inputmode="numeric" value="' + (b.discount_amt || 0) + '" placeholder="Discount ' + esc(CFG.locale.currencySymbol) + '" class="p-2 border border-sand-200 rounded-lg">' +
        '</div>' +
        '<div id="bl-mrow-' + id + '" class="' + (b.payment_method === 'membership' ? '' : 'hidden') + ' border border-indigo-200 bg-indigo-50 rounded-lg p-2 space-y-1 text-xs">' +
        '<div class="font-semibold text-indigo-900">Membership / Gift Certificate</div>' +
        '<div class="flex gap-2">' +
        '<input id="bl-mcode-' + id + '" value="' + esc(b.membership_id ? '(linked: ' + b.membership_id.slice(0,8) + '…)' : '') + '" placeholder="Enter M-N or GC-N code" class="flex-1 p-2 border border-sand-200 rounded-lg bg-white">' +
        '<button type="button" onclick="blLookupMembership(\'' + id + '\')" class="px-3 py-1.5 bg-indigo-700 text-white rounded-lg font-bold text-xs">Look up</button>' +
        '</div>' +
        '<input type="hidden" id="bl-mid-' + id + '" value="' + esc(curMid) + '">' +
        '<div id="bl-mresult-' + id + '" class="text-[11px] text-indigo-800"></div>' +
        '</div>' +
        '<button onclick="dvBillingSave(\'' + id + '\', this)" class="w-full py-2 bg-teal-700 text-white rounded-lg font-bold text-xs">Save Billing</button>' +
        '</div>';
    if (panelTd) {
        panelTd.innerHTML = panelHtml;
    } else {
        const tr = btn ? btn.closest('tr') : null;
        if (tr) tr.insertAdjacentHTML('afterend', '<tr><td colspan="7" class="px-3 pb-1 pt-0">' + panelHtml + '</td></tr>');
    }
}

/* FIX #4: billing panel split-payment helpers */
function blSplitToggle(id) {
    const on  = document.getElementById('bl-split-' + id)?.checked;
    const row = document.getElementById('bl-splitrow-' + id);
    if (row) row.classList[on ? 'remove' : 'add']('hidden');
    if (on) blSplitCalc2(id);
}
function blSplitCalc2(id) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const fullNet = Math.max(0, (b.price || 0) + (Number(document.getElementById('bl-addonamt-' + id)?.value) || 0) - (Number(document.getElementById('bl-discamt-' + id)?.value) || 0));
    /* Feature 3: if partial payment, split is on the balance only */
    const paidEntry = parsePaidFromNotes(b.notes);
    const net = paidEntry ? Math.max(0, fullNet - paidEntry.amt) : fullNet;
    const a1  = Math.round(Number(document.getElementById('bl-sa1-' + id)?.value) || 0);
    const a2  = net - a1;
    const lbl = document.getElementById('bl-sa2lbl-' + id);
    if (lbl) lbl.innerText = a2 >= 0 ? (a2 > 0 ? '= ' + money(a2) : '(₹0 remaining)') : '⚠ exceeds total';
}
function blGstRefresh(id) {
    if (!GST_PCT) return;
    const el  = document.getElementById('bl-gst-' + id); if (!el) return;
    const b   = DV.rows.find(r => r.id === id); if (!b) return;
    const pm  = document.getElementById('bl-pm-' + id)?.value || 'pending';
    const fullNet = Math.max(0, (b.price || 0) + (Number(document.getElementById('bl-addonamt-' + id)?.value) || 0) - (Number(document.getElementById('bl-discamt-' + id)?.value) || 0));
    /* Feature 3: GST is only on the new balance portion being collected */
    const paidEntry = parsePaidFromNotes(b.notes);
    const net = paidEntry ? Math.max(0, fullNet - paidEntry.amt) : fullNet;
    if (!net) { el.innerText = ''; return; }
    const splitOn = document.getElementById('bl-split-' + id)?.checked;
    let nc = 0;
    if (splitOn) {
        const pm2 = document.getElementById('bl-sm2-' + id)?.value || 'cash';
        const a1  = Math.round(Number(document.getElementById('bl-sa1-' + id)?.value) || 0);
        const a2  = Math.max(0, net - a1);
        if (!CASH_MODES.includes(pm))  nc += Math.min(a1, net);
        if (!CASH_MODES.includes(pm2)) nc += Math.min(a2, net);
        nc = Math.min(nc, net);
    } else {
        nc = CASH_MODES.includes(pm) ? 0 : net;
    }
    if (nc <= 0) { el.innerText = ''; return; }
    const gst = Math.round(nc * GST_PCT / 100);
    el.innerText = '+' + GST_PCT + '% GST on ' + money(nc) + ' = ' + money(gst) + ' (new portion only)';
}

async function dvBillingSave(id, btn) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const pm       = document.getElementById('bl-pm-' + id).value;
    const addonTxt = document.getElementById('bl-addon-' + id).value.trim();
    const addonAmt = Math.round(Number(document.getElementById('bl-addonamt-' + id).value) || 0);
    const discTxt  = document.getElementById('bl-disc-' + id).value.trim();
    const discAmt  = Math.round(Number(document.getElementById('bl-discamt-' + id).value) || 0);
    const midEl    = document.getElementById('bl-mid-' + id);
    const membershipId = midEl ? (midEl.value || null) : null;

    /* FIX #4: resolve split payment for billing panel */
    /* Feature 3: if partial payment exists, split is on balance amount only */
    const splitOn = document.getElementById('bl-split-' + id)?.checked;
    const paidTagEntry = parsePaidFromNotes(b.notes);
    const fullNet = Math.max(0, (b.price || 0) + addonAmt - discAmt);
    const balanceAmt = paidTagEntry ? Math.max(0, fullNet - paidTagEntry.amt) : fullNet;
    let finalPm = pm, splitNoteTag = '';
    if (splitOn) {
        const pm2 = document.getElementById('bl-sm2-' + id)?.value || 'cash';
        const a1raw = document.getElementById('bl-sa1-' + id)?.value;
        const result = buildSplitPayload(pm, a1raw, pm2, null, balanceAmt, false);
        if (result.err) { alert(result.err); return; }
        finalPm = result.dominant;
        splitNoteTag = result.noteTag;
    }

    if (addonAmt > 0 && !addonTxt) { alert('Describe the add-on, or set amount to 0.'); return; }
    if (addonTxt.length > 80)      { alert('Add-on description max 80 characters.'); return; }
    if (discTxt.length > 80)       { alert('Discount reason max 80 characters.'); return; }
    if (discAmt < 0)               { alert('Discount amount cannot be negative.'); return; }
    if (finalPm === 'membership' && !membershipId) { alert('Look up and select a Membership or Gift Certificate first.'); return; }

    btn.disabled = true; btn.innerText = 'Saving…';
    const { data, error } = await sb.rpc('update_booking_billing', {
        p_booking_id:     id,
        p_payment_method: finalPm,
        p_addon_text:     addonTxt || null,
        p_addon_amt:      addonAmt,
        p_discount_text:  discTxt || null,
        p_discount_amt:   discAmt,
        p_membership_id:  membershipId || null
    });
    btn.disabled = false; btn.innerText = 'Save Billing';
    if (error) { alert('Could not save: ' + error.message); return; }
    const blMsg = { not_confirmed: 'Only confirmed bookings can be edited.',
        badaddon: 'Add-on needs a description and a valid amount.',
        baddiscount: 'Discount exceeds the booking total, or reason is too long.',
        invalid: 'Invalid payment method.',
        membership_required: 'Select a membership or gift certificate.',
        membership_not_found: 'That membership was not found.',
        membership_inactive: 'That membership is no longer active.',
        membership_exhausted: 'No sessions remaining on that membership.',
        no_booking: 'Booking not found or not yours to change.' }[data];
    if (blMsg) { alert(blMsg); return; }
    else if (data !== 'ok') { alert('Unexpected result: ' + data); return; }
    /* FIX #4: persist split payment tag by patching the notes column directly */
    /* Feature 3: strip [[PAID:...]] tag when payment is now complete */
    const paidEntry = parsePaidFromNotes(b.notes);
    if (splitOn) {
        const cleanedNotes = stripAllMeta(b.notes || '');
        const newNotes = cleanedNotes + splitNoteTag;
        await sb.from('bookings').update({ notes: newNotes }).eq('id', id);
    } else if (paidEntry) {
        /* Partial payment is now being completed — strip [[PAID:...]] tag */
        const cleanedNotes = stripAllMeta(b.notes || '');
        await sb.from('bookings').update({ notes: cleanedNotes || 'None' }).eq('id', id);
    } else {
        /* If split was removed, strip any existing [[SP:...]] tag */
        const cleaned = stripSplitNote(b.notes || '');
        if (cleaned !== (b.notes || '')) await sb.from('bookings').update({ notes: cleaned }).eq('id', id);
    }
    dvLoad();
}

/* ============================================================
   17. EXPENSES  (expenses table)
   ============================================================ */
let EXP = { rows: [], canEdit: false, uuidCache: {} };

function expApplyRole(role) { EXP.canEdit = role === 'owner' || role === 'manager'; }
function expToggleAdd() { document.getElementById('expAddForm').classList.toggle('hidden'); }

/**
 * On the v2 backend the expenses.branch_id column is a UUID FK to branches(id).
 * The dvBranch <select> holds the branch *code* (e.g. "vv", "def", "cp") from the
 * catalog — not a UUID.  This helper resolves code → UUID with one DB call, cached
 * for the rest of the session so subsequent loads are instant.
 * On the legacy backend the select value is used as-is (expenses table doesn't exist there).
 */
async function expResolveBranchUuid(code) {
    if (!V2) return code;                              // legacy: no UUID needed
    if (EXP.uuidCache[code]) return EXP.uuidCache[code];
    const { data, error } = await sb.from('branches').select('id').eq('code', code).limit(1);
    if (error || !data || !data.length) return null;
    EXP.uuidCache[code] = data[0].id;
    return data[0].id;
}

async function expLoad() {
    const branchCode = document.getElementById('dvBranch').value;
    const date       = document.getElementById('dvDate').value || ymdLocal(new Date());
    const listEl     = document.getElementById('expList');
    const sumEl      = document.getElementById('expSummary');
    if (!listEl || !sumEl) return;
    if (branchCode === 'all') {
        listEl.innerHTML = '<div class="text-sand-800 py-2">Select a single branch to view expenses.</div>';
        sumEl.innerHTML = ''; EXP.rows = []; return;
    }
    const branchId = await expResolveBranchUuid(branchCode);
    if (!branchId) { listEl.innerHTML = '<div class="text-rose-700">Could not resolve branch ID.</div>'; return; }
    const { data, error } = await sb.from('expenses').select('*')
        .eq('branch_id', branchId).eq('expense_date', date).order('created_at', { ascending: true });
    if (error) { listEl.innerHTML = '<div class="text-rose-700">Could not load expenses: ' + esc(error.message) + '</div>'; return; }
    EXP.rows = data || [];
    expRender();
}

function expRender() {
    const listEl = document.getElementById('expList');
    const sumEl  = document.getElementById('expSummary');
    if (!listEl || !sumEl) return;
    if (!EXP.rows.length) { listEl.innerHTML = '<div class="text-sand-800 py-1">No expenses logged for this date.</div>'; sumEl.innerHTML = ''; return; }
    const pmCls = { cash: 'bg-teal-100 text-teal-800', upi: 'bg-cyan-100 text-cyan-800', card: 'bg-sky-100 text-sky-800' };
    listEl.innerHTML = EXP.rows.map(e => {
        const pc = pmCls[e.payment_mode] || 'bg-sand-100 text-sand-800';
        return `<div class="flex items-start justify-between gap-2 py-1.5 border-b border-sand-100 last:border-0">
            <div class="flex-1 min-w-0"><span class="font-semibold text-brand-900 break-words">${esc(e.description)}</span>
                <span class="ml-2 px-1.5 py-0.5 rounded text-[10px] font-semibold ${pc}">${e.payment_mode}</span></div>
            <div class="font-bold text-brand-900 whitespace-nowrap">${money(e.amount)}</div>
            ${EXP.canEdit ? `<button onclick="expEdit('${e.id}')" class="px-2 py-0.5 bg-sand-100 text-sand-800 rounded text-[10px] font-semibold no-print">Edit</button>
            <button onclick="expDelete('${e.id}')" class="px-2 py-0.5 bg-rose-100 text-rose-800 rounded text-[10px] font-semibold no-print">Del</button>` : ''}</div>`;
    }).join('');
    const totalExp = EXP.rows.reduce((s, e) => s + e.amount, 0);
    const cashExp  = EXP.rows.filter(e => e.payment_mode === 'cash').reduce((s, e) => s + e.amount, 0);
    const live     = DV.rows.filter(b => b.status === 'confirmed');
    const cashRev  = live.filter(b => b.payment_method === 'cash').reduce((s, b) => s + (b.price || 0) + (b.addon_amt || 0) - (b.discount_amt || 0), 0);
    const netCash  = cashRev - cashExp;
    sumEl.innerHTML = `<div class="flex flex-wrap gap-4 text-xs mt-1">
        <span>Total Expenses: <strong class="text-rose-700">${money(totalExp)}</strong></span>
        <span>Cash Expenses: <strong class="text-rose-700">${money(cashExp)}</strong></span>
        <span>Cash Revenue: <strong class="text-emerald-700">${money(cashRev)}</strong></span>
        <span class="font-bold">Net Cash in Hand: <strong class="${netCash >= 0 ? 'text-emerald-700' : 'text-rose-700'}">${money(netCash)}</strong></span>
        </div>`;
}

async function expSave(btn) {
    const branchCode = document.getElementById('dvBranch').value;
    const date       = document.getElementById('dvDate').value || ymdLocal(new Date());
    const desc       = document.getElementById('expDesc').value.trim();
    const amt        = Math.round(Number(document.getElementById('expAmt').value) || 0);
    const mode       = document.getElementById('expMode').value;
    if (branchCode === 'all') { alert('Select a specific branch before logging an expense.'); return; }
    if (!desc)             { alert('Enter a description.'); return; }
    if (desc.length > 160) { alert('Description must be 160 characters or less.'); return; }
    if (amt < 1)           { alert('Enter a valid amount (' + CFG.locale.currencySymbol + '1 or more).'); return; }
    btn.disabled = true; btn.innerText = 'Saving…';
    const branchId = await expResolveBranchUuid(branchCode);
    if (!branchId) { btn.disabled = false; btn.innerText = 'Save Expense'; alert('Could not resolve branch ID. Please try again.'); return; }
    const { error } = await sb.from('expenses').insert({ branch_id: branchId, expense_date: date, description: desc, amount: amt, payment_mode: mode });
    btn.disabled = false; btn.innerText = 'Save Expense';
    if (error) { alert('Could not save: ' + error.message); return; }
    document.getElementById('expDesc').value = '';
    document.getElementById('expAmt').value  = '';
    document.getElementById('expAddForm').classList.add('hidden');
    expLoad();
}

async function expEdit(id) {
    if (!EXP.canEdit) return;
    const e = EXP.rows.find(r => r.id === id); if (!e) return;
    const desc = prompt('Edit description:', e.description);
    if (desc === null) return;
    if (!desc.trim() || desc.trim().length > 160) { alert('Description must be 1–160 characters.'); return; }
    const amtStr = prompt('Edit amount (' + CFG.locale.currencySymbol + '):', String(e.amount));
    if (amtStr === null) return;
    const amt = Math.round(Number(amtStr));
    if (isNaN(amt) || amt < 1) { alert('Enter a valid amount.'); return; }
    const { error } = await sb.from('expenses').update({ description: desc.trim(), amount: amt }).eq('id', id);
    if (error) { alert('Could not update: ' + error.message); return; }
    expLoad();
}

async function expDelete(id) {
    if (!EXP.canEdit) return;
    const e = EXP.rows.find(r => r.id === id); if (!e) return;
    if (!confirm('Delete expense: ' + e.description + '?')) return;
    const { error } = await sb.from('expenses').delete().eq('id', id);
    if (error) { alert('Could not delete: ' + error.message); return; }
    expLoad();
}




/* ============================================================
   18. END THERAPY  (end_therapy RPC — frees room/therapist, keeps revenue)
   ============================================================ */
async function dvEndTherapy(id) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    if (!confirm('End therapy early for ' + b.name + ' at ' + minsToText(b.start_min) + '?\n\nRevenue stays in today\'s totals. The room and therapist are freed immediately.')) return;
    const { data, error } = await sb.rpc('end_therapy', { p_booking_id: id });
    if (error) { alert('Could not end therapy: ' + error.message); return; }
    const msg = { not_found: 'Booking not found.', forbidden: 'No permission.',
                  not_confirmed: 'Only confirmed bookings can be ended.',
                  already_ended: 'Therapy already ended for this booking.' }[data];
    if (msg) { alert(msg); return; }
    dvLoad();
}

/* ============================================================
   19. GST PREVIEW in walk-in booking form
   FIX #5: GST is calculated only on the non-cash portion.
   ============================================================ */
function aGstRefresh() {
    const el = document.getElementById('aGstPreview');
    if (!el || GST_PCT <= 0) return;
    const pm = document.getElementById('aPayMethod').value;
    const [, , priceStr] = (document.getElementById('aSrv').value || '').split('|');
    const price  = Number(priceStr) || 0;
    const addonAmt = FEATURES.addons ? Math.round(Number(document.getElementById('aAddonAmt').value) || 0) : 0;
    const discAmt  = Math.round(Number(document.getElementById('aDiscAmt').value) || 0);
    const net = Math.max(0, price + addonAmt - discAmt);
    if (!net) { el.classList.add('hidden'); return; }
    /* FIX #5: determine non-cash portion for split payment UI */
    const splitOn = document.getElementById('aSplitToggle')?.checked;
    let ncPortion = 0;
    if (splitOn) {
        const pm2 = document.getElementById('aSplitMode')?.value || '';
        const a1  = Math.round(Number(document.getElementById('aSplitAmt1')?.value) || 0);
        const a2  = Math.max(0, net - a1);
        if (!CASH_MODES.includes(pm))  ncPortion += a1;
        if (!CASH_MODES.includes(pm2)) ncPortion += a2;
        ncPortion = Math.min(ncPortion, net);
    } else {
        ncPortion = CASH_MODES.includes(pm) ? 0 : net;
    }
    if (ncPortion <= 0) { el.classList.add('hidden'); el.innerText = ''; return; }
    const gst = Math.round(ncPortion * GST_PCT / 100);
    el.innerText = '+' + GST_PCT + '% GST on ' + money(ncPortion) + ' non-cash = ' + money(gst) + ' → Grand Total ' + money(net + gst);
    el.classList.remove('hidden');
}

/* ============================================================
   20. MEMBERSHIP ROW TOGGLE in walk-in form
   ============================================================ */
function aMembershipRowToggle() {
    const pm  = document.getElementById('aPayMethod').value;
    const row = document.getElementById('aMembershipRow');
    if (!row) return;
    if (pm === 'membership') row.classList.remove('hidden');
    else row.classList.add('hidden');
}

/* ============================================================
   20b. SPLIT PAYMENT UI HELPERS (Fix #4)
   ============================================================ */
function aSplitToggleChange() {
    const on = document.getElementById('aSplitToggle')?.checked;
    const row = document.getElementById('aSplitRow');
    if (row) row.classList[on ? 'remove' : 'add']('hidden');
    if (on) aSplitAmt1Change();
}
function aSplitAmt1Change() {
    const [, , priceStr] = (document.getElementById('aSrv').value || '').split('|');
    const price  = Number(priceStr) || 0;
    const addonAmt = FEATURES.addons ? Math.round(Number(document.getElementById('aAddonAmt')?.value) || 0) : 0;
    const discAmt  = Math.round(Number(document.getElementById('aDiscAmt')?.value) || 0);
    const net = Math.max(0, price + addonAmt - discAmt);
    const a1 = Math.round(Number(document.getElementById('aSplitAmt1')?.value) || 0);
    const a2 = net - a1;
    const lbl = document.getElementById('aSplitAmt2Label');
    if (lbl) lbl.innerText = a2 >= 0 ? (a2 > 0 ? '= ' + money(a2) : '(remaining ₹0)') : '⚠ exceeds total';
}
/* Reset split UI fields after booking saved */
function aSplitReset() {
    const tog = document.getElementById('aSplitToggle');
    if (tog) tog.checked = false;
    aSplitToggleChange();
    const a1 = document.getElementById('aSplitAmt1');
    if (a1) a1.value = '';
    const sm = document.getElementById('aSplitMode');
    if (sm) sm.value = 'cash';
    const lbl = document.getElementById('aSplitAmt2Label');
    if (lbl) lbl.innerText = '';
}
/* Build the notes suffix + dominant payment method from walk-in form split fields */
function aGetSplitPayload(net, pm1) {
    const on = document.getElementById('aSplitToggle')?.checked;
    if (!on) return { noteTag: '', dominant: pm1 };
    const pm2 = document.getElementById('aSplitMode')?.value || 'cash';
    const a1  = Math.round(Number(document.getElementById('aSplitAmt1')?.value) || 0);
    const result = buildSplitPayload(pm1, a1, pm2, null, net, false);
    return result;
}


/* ============================================================
   21. NA PHONE AUTO-CODE + 4-DIGIT CLIENT CODE TRIGGER
   ============================================================ */
function aPhoneAutoCode() {
    const raw    = document.getElementById('aPhone').value.trim();
    const codeEl = document.getElementById('aClientCode');
    if (/^\d{10}$/.test(raw)) {
        const last4 = raw.slice(-4);
        if (!codeEl.value || codeEl.value === codeEl.dataset.auto) {
            codeEl.value = last4;
            codeEl.dataset.auto = last4;
            aClientCodeTrigger();
        }
    }
}

let _clientCodeTimer = null;
function aClientCodeTrigger() {
    clearTimeout(_clientCodeTimer);
    const code = document.getElementById('aClientCode').value.trim();
    if (!/^\d{4}$/.test(code)) return;
    _clientCodeTimer = setTimeout(() => aLookupClientByCode(code), 600);
}

async function aLookupClientByCode(code) {
    const card    = document.getElementById('aClientCard');
    const body    = document.getElementById('aClientCardBody');
    const mbrList = document.getElementById('mbrList');
    if (!card || !body) return;
    body.innerHTML = '<div class="text-sand-800">Looking up…</div>';
    card.classList.remove('hidden');

    const { data, error } = await sb.rpc('lookup_client_by_code', { p_code: code });
    if (error || !data || data.status !== 'ok') {
        body.innerHTML = '<div class="text-rose-700">Could not look up: ' + esc(error ? error.message : (data && data.status) || 'unknown') + '</div>';
        return;
    }

    const profiles = data.profiles || [];
    const mbrs     = data.memberships || [];

    let html = `<div class="font-semibold text-brand-900">Code: ${esc(code)} · ${data.visit_count} visit(s)${data.last_visit_date ? ' · Last: ' + esc(data.last_visit_date) + (data.last_treatment ? ' — ' + esc(data.last_treatment) : '') : ''}</div>`;

    if (profiles.length) {
        html += '<div class="mt-1 font-semibold text-brand-800">Known guests:</div>';
        html += profiles.map(p => `<div class="pl-2 border-l-2 border-brand-300">
            <span class="font-semibold">${esc(p.client_name || '—')}</span>${p.phone ? ' · ' + esc(p.phone) : ''}
            ${p.preferences ? `<div class="text-sand-800 italic">${esc(p.preferences)}</div>` : ''}
        </div>`).join('');
    } else {
        html += '<div class="text-sand-800 italic">No profile on file for this code.</div>';
    }

    if (mbrs.length) {
        html += '<div class="mt-2 font-semibold text-brand-800">Active Memberships / GC:</div>';
        html += mbrs.map(m => {
            const cls = m.kind === 'membership' ? 'bg-indigo-50 border-indigo-200' : 'bg-emerald-50 border-emerald-200';
            return `<div class="border ${cls} rounded-lg p-2 flex items-center justify-between gap-2">
                <div><span class="font-bold text-brand-900">${esc(m.code)}</span>
                <span class="text-sand-800 ml-1">${esc(m.holder_name)} · ${m.remaining_sessions}/${m.total_sessions} sessions${m.expires_on ? ' · exp ' + esc(m.expires_on) : ''}</span></div>
                <button type="button" onclick="aSelectMembership('${esc(m.id)}','${esc(m.code)}')" class="px-2 py-1 bg-indigo-700 text-white rounded font-bold text-[10px]">Use</button>
            </div>`;
        }).join('');
    }
    body.innerHTML = html;

    if (mbrList) {
        mbrList.innerHTML = mbrs.length
            ? mbrs.map(m => `<div class="flex flex-wrap items-center justify-between gap-2 py-1 border-b border-sand-100 last:border-0">
                <span class="font-bold">${esc(m.code)}</span>
                <span class="text-sand-800">${esc(m.holder_name)} · ${m.remaining_sessions}/${m.total_sessions} sessions · ${esc(m.branch_name)}</span>
                ${m.expires_on ? `<span class="text-sand-800">exp ${esc(m.expires_on)}</span>` : ''}
              </div>`).join('')
            : '<div class="text-sand-800">No active memberships for this code.</div>';
    }
}

function aClientCardClose() { document.getElementById('aClientCard').classList.add('hidden'); }

function aSelectMembership(id, code) {
    let hiddenEl = document.getElementById('aMembershipId');
    if (!hiddenEl) {
        hiddenEl = document.createElement('input');
        hiddenEl.type = 'hidden'; hiddenEl.id = 'aMembershipId';
        document.getElementById('dvAdd').appendChild(hiddenEl);
    }
    hiddenEl.value = id;
    document.getElementById('aPayMethod').value = 'membership';
    document.getElementById('aMembershipRow').classList.remove('hidden');
    document.getElementById('aMembershipCode').value = code;
    document.getElementById('aMembershipResult').innerText = '✓ Selected: ' + code;
    aGstRefresh();
}


/* ============================================================
   22. MEMBERSHIP LOOKUP in walk-in form (by code like M-3)
   ============================================================ */
async function aLookupMembership(btn) {
    const code    = document.getElementById('aMembershipCode').value.trim();
    const resEl   = document.getElementById('aMembershipResult');
    const locId   = aLocId();
    if (!code) { resEl.innerText = 'Enter a code (e.g. M-3 or GC-1).'; return; }

    btn.disabled = true; btn.innerText = '…';
    const branchId = await expResolveBranchUuid(locId);
    if (!branchId) { resEl.innerText = 'Could not resolve branch.'; btn.disabled = false; btn.innerText = 'Look up'; return; }

    const { data, error } = await sb.from('memberships')
        .select('id,code,kind,holder_name,remaining_sessions,total_sessions,expires_on,active')
        .eq('code', code).eq('branch_id', branchId).limit(1);

    btn.disabled = false; btn.innerText = 'Look up';
    if (error || !data || !data.length) { resEl.innerText = 'No membership found with code "' + code + '" at this branch.'; return; }
    const m = data[0];
    if (!m.active)                 { resEl.innerText = '⚠️ ' + m.code + ' is inactive.'; return; }
    if (m.remaining_sessions <= 0) { resEl.innerText = '⚠️ ' + m.code + ' has no sessions remaining.'; return; }
    if (m.expires_on && m.expires_on < ymdLocal(new Date())) { resEl.innerText = '⚠️ ' + m.code + ' expired on ' + m.expires_on + '.'; return; }

    aSelectMembership(m.id, m.code);
    resEl.innerText = '✓ ' + m.code + ' — ' + m.holder_name + ' · ' + m.remaining_sessions + '/' + m.total_sessions + ' sessions' + (m.expires_on ? ' · exp ' + m.expires_on : '');
}

/* ============================================================
   23. BILLING PANEL membership row toggle + lookup
   ============================================================ */
function blMembershipRowToggle(id) {
    const pm  = document.getElementById('bl-pm-' + id).value;
    const row = document.getElementById('bl-mrow-' + id);
    if (!row) return;
    if (pm === 'membership') row.classList.remove('hidden');
    else row.classList.add('hidden');
}

async function blLookupMembership(id) {
    const code  = document.getElementById('bl-mcode-' + id).value.trim();
    const resEl = document.getElementById('bl-mresult-' + id);
    const midEl = document.getElementById('bl-mid-' + id);
    const b     = DV.rows.find(r => r.id === id);
    if (!code || !b) { resEl.innerText = 'Enter a code (e.g. M-3 or GC-1).'; return; }

    const branchId = await expResolveBranchUuid(b.loc_id);
    if (!branchId) { resEl.innerText = 'Could not resolve branch.'; return; }

    const { data, error } = await sb.from('memberships')
        .select('id,code,kind,holder_name,remaining_sessions,total_sessions,expires_on,active')
        .eq('code', code).eq('branch_id', branchId).limit(1);

    if (error || !data || !data.length) { resEl.innerText = 'No membership found with that code at this branch.'; return; }
    const m = data[0];
    if (!m.active) { resEl.innerText = '⚠️ ' + m.code + ' is inactive.'; return; }
    if (m.remaining_sessions <= 0 && b.membership_id !== m.id) {
        resEl.innerText = '⚠️ ' + m.code + ' has no sessions remaining.'; return;
    }
    midEl.value = m.id;
    resEl.innerText = '✓ ' + m.code + ' — ' + m.holder_name + ' · ' + m.remaining_sessions + '/' + m.total_sessions + ' sessions';
}


/* ============================================================
   24. MEMBERSHIPS PANEL  (create_membership RPC)
   ============================================================ */
function mbrToggleAdd() {
    document.getElementById('mbrAddForm').classList.toggle('hidden');
}

async function mbrSave(btn) {
    const branchCode = document.getElementById('dvBranch').value;
    if (branchCode === 'all') { alert('Select a specific branch before creating a membership.'); return; }

    const kind     = document.getElementById('mbrKind').value;
    const code     = document.getElementById('mbrCode').value.trim() || null;
    const holder   = document.getElementById('mbrHolder').value.trim();
    const rawPhone = document.getElementById('mbrPhone').value.trim();
    const phone    = (!rawPhone || rawPhone.toUpperCase() === 'NA') ? 'NA' : cleanPhone(rawPhone);
    const cliCode  = document.getElementById('mbrClientCode').value.trim() || null;
    const sessions = Math.round(Number(document.getElementById('mbrSessions').value) || 0);
    const amt      = Math.round(Number(document.getElementById('mbrAmt').value) || 0);
    const mode     = document.getElementById('mbrPayMode').value;
    const expires  = document.getElementById('mbrExpires').value || null;
    const notes    = document.getElementById('mbrNotes').value.trim() || null;

    if (!holder)              { alert('Enter the holder name.'); return; }
    if (!sessions || sessions < 1) { alert('Enter the number of sessions (minimum 1).'); return; }
    if (phone !== 'NA' && rawPhone && !PHONE_RE.test(phone)) {
        alert('Enter a valid 10-digit phone, leave blank, or type NA.'); return;
    }

    btn.disabled = true; btn.innerText = 'Saving…';
    const branchId = await expResolveBranchUuid(branchCode);
    if (!branchId) {
        btn.disabled = false; btn.innerText = 'Save Package';
        alert('Could not resolve branch ID.'); return;
    }

    const { data, error } = await sb.rpc('create_membership', {
        p_branch_id: branchId, p_kind: kind, p_holder_name: holder,
        p_phone: phone, p_total_sessions: sessions,
        p_amount_paid: amt, p_payment_mode: mode,
        p_notes: notes, p_expires_on: expires || null,
        p_code: code, p_client_code: cliCode
    });
    btn.disabled = false; btn.innerText = 'Save Package';

    if (error) { alert('Could not save: ' + error.message); return; }
    const why = {
        forbidden: 'No permission to create memberships.',
        invalid_kind: 'Choose Membership or Gift Certificate.',
        invalid_sessions: 'Sessions must be a positive number.',
        invalid_amount: 'Amount cannot be negative.',
        invalid_payment_mode: 'Invalid payment mode selected.',
        invalid_name: 'Enter the holder name.',
        code_exists: 'A membership with that code already exists. Use a different code.'
    }[data && data.status];
    if (why) { alert(why); return; }
    if (!data || data.status !== 'ok') { alert('Unexpected result: ' + JSON.stringify(data)); return; }

    alert('Saved! Code: ' + data.code);
    ['mbrHolder','mbrPhone','mbrClientCode','mbrSessions','mbrAmt','mbrCode','mbrNotes','mbrExpires'].forEach(id => {
        const el = document.getElementById(id); if (el) el.value = '';
    });
    document.getElementById('mbrAddForm').classList.add('hidden');
    // Refresh the client card if one is open
    const codeEl = document.getElementById('aClientCode');
    if (codeEl && /^\d{4}$/.test(codeEl.value.trim())) aLookupClientByCode(codeEl.value.trim());
}

