/* ============================================================
   src/js/utils.js — Pure helpers: formatting, split/partial-payment note tags, GST, phone cleaning
   Concatenated at build time by scripts/build.mjs (no ES modules).
   ============================================================ */
const pad2 = n => String(n).padStart(2, '0');
const ymdLocal = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
function minsToText(m) {
    const h = Math.floor(m / 60) % 24, mm = m % 60;          // past midnight (≥ 1440) wraps: 1470 → 12:30 AM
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
/* ============================================================
   GROUP BOOKINGS — [[GRP:<groupId>:PRIMARY]] / [[GRP:<groupId>:CHILD]] in notes
   One booking per guest (own room / therapy / therapists). The PRIMARY (Guest 1) carries the single payment for the
   whole group; CHILD bookings are billed ₹0 ("Paid via Guest 1") so revenue is never double-counted.
   ============================================================ */
function parseGroupFromNotes(notes) {
    const m = String(notes || '').match(/\[\[GRP:([A-Za-z0-9]+):(PRIMARY|CHILD)\]\]/);
    return m ? { gid: m[1], role: m[2] } : null;
}
const isGroupChild = b => { const g = parseGroupFromNotes(b && b.notes); return !!(g && g.role === 'CHILD'); };
const ownNet = b => Math.max(0, (b.price || 0) + (b.addon_amt || 0) - (b.discount_amt || 0));
const dvRowsOr = rows => rows || (typeof DV !== 'undefined' && DV ? DV.rows : []) || [];
/** Confirmed bookings of the same group (other than b), optionally only one role. */
function groupMembers(b, rows, role) {
    const g = parseGroupFromNotes(b && b.notes); if (!g) return [];
    return dvRowsOr(rows).filter(x => x.id !== b.id && (!x.status || x.status === 'confirmed')
        && (y => y && y.gid === g.gid && (!role || y.role === role))(parseGroupFromNotes(x.notes)));
}
const groupPrimaryOf = (b, rows) => groupMembers(b, rows, 'PRIMARY')[0] || null;
/** Amount billed on this booking: own net; a group PRIMARY adds its CHILD bookings' therapy amounts; a CHILD is ₹0. */
function bkNet(b, rows) {
    const g = parseGroupFromNotes(b && b.notes);
    if (g && g.role === 'CHILD') return 0;
    if (g && g.role === 'PRIMARY') return ownNet(b) + groupMembers(b, rows, 'CHILD').reduce((s, c) => s + ownNet(c), 0);
    return ownNet(b);
}

/* Correctly computed GST for a booking row — honours split-payment non-cash-only rule (group-aware: see bkNet) */
function computeGstAmt(b, rows) {
    if (!GST_PCT) return b.gst_amt || 0;
    const split = parseSplitFromNotes(b.notes);
    const net = bkNet(b, rows);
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
    const netTotal = bkNet(b);
    return Math.max(0, netTotal - paid.amt);
}

/** Rupees collected per payment mode across confirmed bookings (net of discounts, before GST).
 *  - full payment            → net total to payment_method
 *  - [[SP:m1:a1:m2:a2]]      → a1 to m1, a2 to m2
 *  - [[PAID:amt:mode]]       → amt to mode (mode 'split' + SP tag → spread over the SP modes);
 *                              if payment_method is no longer 'pending', the remaining balance goes to payment_method
 *  - pending without PAID    → not counted
 *  - MEMBERSHIP REDEMPTION   → never revenue: any 'membership' amount (full, split part or PAID part) is dropped, so only
 *                              the out-of-pocket cash / UPI / card portion of a split counts
 *  - GROUP                   → PRIMARY counts the whole group (bkNet); CHILD bookings are skipped (₹0)
 *  The grand sum (plus membership_sales) equals dvKpi's Net Revenue. Returns { cash, upi, upi2, card, ... } (modes > 0). */
function paymentModeTotals(rows) {
    const out = {};
    const add = (m, a) => { a = Math.round(Number(a) || 0); if (!m || m === 'pending' || m === 'membership' || a <= 0) return; out[m] = (out[m] || 0) + a; };
    for (const b of (rows || [])) {
        if (b.status && b.status !== 'confirmed') continue;
        if (isGroupChild(b)) continue;
        const pm    = b.payment_method || 'pending';
        const net   = bkNet(b, rows);
        const split = parseSplitFromNotes(b.notes);
        const paid  = parsePaidFromNotes(b.notes);
        if (paid) {
            if (paid.mode === 'split' && split) {
                const tot = split[0].amt + split[1].amt || 1;
                const a1 = Math.round(paid.amt * split[0].amt / tot);
                add(split[0].mode, a1); add(split[1].mode, paid.amt - a1);
            } else add(paid.mode === 'split' ? 'cash' : paid.mode, paid.amt);
            if (pm !== 'pending') add(pm, net - paid.amt);
        } else if (pm !== 'pending') {
            if (split) { add(split[0].mode, split[0].amt); add(split[1].mode, split[1].amt); }
            else add(pm, net);
        }
    }
    return out;
}
/** Membership / gift-certificate PURCHASES (membership_sales rows: { amount, payment_mode }) per payment mode. */
function membershipSalesTotals(sales) {
    const out = {};
    for (const s of (sales || [])) { const a = Math.round(Number(s.amount) || 0); if (a > 0 && s.payment_mode) out[s.payment_mode] = (out[s.payment_mode] || 0) + a; }
    return out;
}
/** Sum per-mode totals objects: mergeModeTotals({cash:1},{cash:2,upi:3}) → {cash:3,upi:3} */
function mergeModeTotals(...ts) {
    const out = {};
    for (const t of ts) for (const [k, v] of Object.entries(t || {})) out[k] = (out[k] || 0) + v;
    return out;
}
/** "Cash ₹18,000 · UPI ₹16,000 · Card ₹8,500" (fixed mode order, zero modes omitted) */
function paymentModeSummary(rows) { return modeTotalsSummary(paymentModeTotals(rows)); }
function modeTotalsSummary(t) {
    const order = ['cash', 'upi', 'upi2', 'card', 'membership'];
    const keys = order.filter(k => t[k]).concat(Object.keys(t).filter(k => !order.includes(k)));
    return keys.map(k => (k === 'membership' ? 'Membership' : pmShort(k)) + ' ' + money(t[k])).join(' · ');
}


/** therapist_id -> display name. Checks today's roster first, then the global map (all branches/dates),
 *  and never exposes a raw UUID. Returns '' for an empty id. */
function therapistNameById(id) {
    if (!id) return '';
    const r = TH.roster.find(x => x.therapist_id === id);
    if (r && r.name && r.name !== '—') return r.name;
    return TH.therapistMap[id] || 'Unknown Therapist';
}
const PAID_MODES = ['cash', 'upi', 'upi2', 'card', 'membership'];
/** Postgres check-constraint failures on bookings (e.g. bookings_check) come back as raw text; explain them. */
function bookingDbErrorText(error) {
    const m = String((error && error.message) || error || '');
    if (/bookings_check\b/.test(m))
        return 'this change would make the session end after midnight, but the database still has the old "end by 12:00 AM" limit on bookings. ' +
               'Ask the admin to apply migration 20261201000100_fix_bookings_check_midnight.sql (see handoff.md). Nothing was changed.';
    return m;
}
/** True when a PostgREST/Postgres error means "this rpc is not installed" (e.g. the legacy Thalasso database). */
const isMissingRpc = error => !!error && (error.code === 'PGRST202' || /could not find the function|does not exist/i.test(error.message || ''));
/** Staff sessions cannot UPDATE public.bookings directly (RLS: status only), so booking edits go through SECURITY DEFINER
 *  rpcs. Calls the rpc; if it is not installed, runs `fallback` (the old direct update, still valid on the legacy DB).
 *  Returns '' on success, otherwise a message for the user (never silent). `refusals` maps rpc result codes to text. */
async function bookingRpc(name, args, fallback, refusals) {
    const { data, error } = await sb.rpc(name, args);
    if (error) {
        if (isMissingRpc(error) && fallback) { const r = await fallback(); return r && r.error ? r.error.message : ''; }
        return error.message;
    }
    if (data === 'ok') return '';
    return ((refusals || {})[data]) || ({ no_booking: 'booking not found or not yours to change', invalid: 'that value is not valid' })[data] || ('unexpected result: ' + data);
}
/** Persist the upgrade-balance metadata (rpc mark_booking_upgrade_pending, 20261202000100). */
const persistUpgradeBalance = (id, up) => bookingRpc('mark_booking_upgrade_pending', { p_booking_id: id, p_notes: up.notes },
    () => sb.from('bookings').update({ notes: up.notes, payment_method: 'pending' }).eq('id', id),
    { not_confirmed: 'only confirmed bookings can be changed',
      membership_booking: 'this booking was paid with a membership / gift certificate — adjust the balance in Billing',
      invalid: 'the paid amount is not valid for this booking' });
/** Inline guest-name edit (rpc update_booking_guest_name, 20261202000200). */
const persistGuestName = (id, name) => bookingRpc('update_booking_guest_name', { p_booking_id: id, p_name: name },
    () => sb.from('bookings').update({ name }).eq('id', id), { invalid: 'the name is empty or too long' });
/** Billing: split-payment tag / cleared [[PAID]] tag (rpc update_booking_notes, 20261202000200). */
const persistBookingNotes = (id, notes) => bookingRpc('update_booking_notes', { p_booking_id: id, p_notes: notes },
    () => sb.from('bookings').update({ notes }).eq('id', id), { invalid: 'the note is too long' });
/** Shared by Change Duration and Change Therapy/Time. Pure: no I/O.
 *  Works out how much the guest has ALREADY paid and, when the new price exceeds it, returns the notes +
 *  payment_method to write so the row shows "Paid X / Y Pending", the Pay button, the PENDING badge and
 *  the KPI counts only the collected amount.
 *  Returns { isUpgrade, alreadyPaid, paidMode, newNet, balance, notes, payment_method, message }. */
function applyUpgradeBalanceMeta(booking, newGrossPrice) {
    const addon = booking.addon_amt || 0, disc = booking.discount_amt || 0;
    const oldNet = (booking.price || 0) + addon - disc;
    const newNet = Math.max(0, (newGrossPrice || 0) + addon - disc);
    const tag = parsePaidFromNotes(booking.notes);
    const split = parseSplitFromNotes(booking.notes);
    const pm = booking.payment_method;
    const pmPaid = PAID_MODES.includes(pm);
    let alreadyPaid = 0, paidMode = pm || 'cash';
    if (tag)                    { alreadyPaid = tag.amt; paidMode = tag.mode; }
    else if (split && pmPaid)   { alreadyPaid = split.reduce((s, p) => s + p.amt, 0); paidMode = 'split'; }
    else if (pmPaid)            { alreadyPaid = oldNet; paidMode = pm; }
    const isUpgrade = alreadyPaid > 0 && newNet > alreadyPaid;
    const balance = isUpgrade ? newNet - alreadyPaid : 0;
    return {
        isUpgrade, alreadyPaid, paidMode, newNet, balance,
        notes: isUpgrade ? (stripAllMeta(booking.notes || '') + buildPaidTag(alreadyPaid, paidMode)).trim() : booking.notes,
        payment_method: isUpgrade ? 'pending' : pm,
        message: isUpgrade ? 'Updated! ' + money(alreadyPaid) + ' already paid — ' + money(balance) + ' Pending payment.' : ''
    };
}

/** Resolve typed text to a therapist from a candidate list [{id,name}]: case-insensitive exact match first,
 *  then a UNIQUE prefix match. Returns {empty:true} for blank input, {id,name} on success, or {err}. */
function resolveTherapistByName(typed, cands) {
    const q = String(typed || '').trim().toLowerCase();
    if (!q) return { empty: true };
    const list = cands || [];
    const exact = list.filter(c => String(c.name).trim().toLowerCase() === q);
    if (exact.length === 1) return { id: exact[0].id, name: exact[0].name };
    const pre = exact.length ? exact : list.filter(c => String(c.name).trim().toLowerCase().startsWith(q));
    if (pre.length === 1) return { id: pre[0].id, name: pre[0].name };
    if (pre.length > 1) return { err: '"' + typed.trim() + '" matches several therapists (' + pre.map(c => c.name).join(', ') + '). Type more of the name.' };
    return { err: 'No arrived therapist named "' + typed.trim() + '" is available for that time. Pick a name from the list, or clear the box for none.' };
}

const capOf = id => ROOMS[id] || 4;
const nowMins = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const PHONE_CORE = CFG.locale.phonePattern;   // e.g. [6-9]\d{9}
const PHONE_RE = new RegExp('^' + PHONE_CORE + '$');
const PHONE_PREFIX_RE = new RegExp('^(00' + CFG.locale.countryCode + '|' + CFG.locale.countryCode + '|0)(?=' + PHONE_CORE + '$)');
const cleanPhone = v => String(v || '').replace(/\D/g, '').replace(PHONE_PREFIX_RE, '');

