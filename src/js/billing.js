/* ============================================================
   src/js/billing.js — Billing / payment editor + billing-panel membership lookup
   Concatenated at build time by scripts/build.mjs (no ES modules).
   ============================================================ */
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
    /* Persist the split-payment tag / clear the partial-payment tag in notes. Direct UPDATEs are denied for staff (RLS),
       so this uses the update_booking_notes rpc, and any failure is shown instead of being swallowed. */
    const paidEntry = parsePaidFromNotes(b.notes);
    let newNotes = null;                                    // null = leave notes alone
    if (splitOn)        newNotes = stripAllMeta(b.notes || '') + splitNoteTag;          // keep [[SP]], drop [[PAID]]
    else if (paidEntry) newNotes = stripAllMeta(b.notes || '') || 'None';               // balance collected: strip [[PAID]] (and any [[SP]])
    else { const cleaned = stripSplitNote(b.notes || ''); if (cleaned !== (b.notes || '')) newNotes = cleaned || 'None'; }  // split removed
    if (newNotes !== null) {
        const nErr = await persistBookingNotes(id, newNotes);
        if (nErr) alert('Billing was saved, but the ' + (splitOn ? 'split-payment' : 'payment') + ' note could not be saved: ' + nErr);
    }
    dvLoad();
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


