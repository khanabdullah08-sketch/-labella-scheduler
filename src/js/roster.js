/* ============================================================
   src/js/roster.js — Therapist attendance roster, eligibility and automatic allocation
   Concatenated at build time by scripts/build.mjs (no ES modules).
   ============================================================ */
/* ============================================================
   13. THERAPIST ATTENDANCE + AUTOMATIC ALLOCATION
   ============================================================ */
/* TH_MAX comes from the tenant config block at the top of this file. */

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
    /* Global id -> name map (all branches, active + inactive, independent of the date's roster) */
    try {
        const { data: allT } = await sb.from('therapists').select('id,name');
        (allT || []).forEach(t => { TH.therapistMap[t.id] = t.name; });
    } catch (e) { /* non-fatal: names fall back to the roster or 'Unknown Therapist' */ }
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

    /* DAILY AUTO-ROLLOVER: when the roster for today OR a future date is empty, copy the therapists of the most recent
       previous day with arrival_min = null (">=" not "===": the console may stay open past midnight). */
    TH.rolloverErr = '';
    if (DV.date >= ymdLocal(new Date()) && roster.length === 0) {
        const { data: prevData, error: prevErr } = await sb.from('therapist_days')
            .select('therapist_id,date,therapists(name,active)')
            .eq('loc_id', DV.branch)
            .lt('date', DV.date)
            .order('date', { ascending: false })
            .limit(200);
        if (prevErr) TH.rolloverErr = 'Could not read the previous roster: ' + prevErr.message;
        if (prevData && prevData.length) {
            /* only the most recent previous day that had a roster; unique active therapists */
            const latest = prevData[0].date;
            const uniqueMap = new Map();
            for (const r of prevData) {
                if (latest !== undefined && r.date !== latest) continue;
                if (r.therapists && r.therapists.active !== false && !uniqueMap.has(r.therapist_id)) {
                    uniqueMap.set(r.therapist_id, r.therapists.name || '—');
                }
            }
            if (uniqueMap.size) {
                /* tenant_id / branch_id / seq are filled by the roster_fill trigger for staff sessions */
                const inserts = [...uniqueMap.keys()].map(tid => ({
                    therapist_id: tid, loc_id: DV.branch, date: DV.date,
                    arrival_min: null, shift_end_min: null
                }));
                const { data: inserted, error: insErr } = await sb.from('therapist_days')
                    .upsert(inserts, { onConflict: 'therapist_id,date', ignoreDuplicates: true })
                    .select('id,therapist_id,arrival_min,shift_end_min,on_leave,seq,therapists(name)');
                if (insErr) {
                    TH.rolloverErr = 'Could not roll over yesterday\'s therapists: ' + insErr.message +
                        (/null value|not-null|arrival_min/i.test(insErr.message) ? ' (run the arrival_min migration in supabase/migrations/20261201000100_fix_bookings_check_midnight.sql)' : '');
                } else {
                    /* re-read so rows that already existed (conflict) are included too */
                    const { data: again } = await sb.from('therapist_days')
                        .select('id,therapist_id,arrival_min,shift_end_min,on_leave,seq,therapists(name)')
                        .eq('loc_id', DV.branch).eq('date', DV.date);
                    roster = ((again && again.length ? again : inserted) || [])
                        .map(r => ({ ...r, name: r.therapists ? r.therapists.name : '—' }))
                        .sort((a, b) => (a.arrival_min ?? 9999) - (b.arrival_min ?? 9999) || (a.seq || 0) - (b.seq || 0));
                }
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
    const warn = TH.rolloverErr ? '<div class="m-2 p-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-semibold">' + esc(TH.rolloverErr) + '</div>' : '';

    if (!TH.roster.length) {
        box.innerHTML = warn + '<div class="p-4 text-center text-sand-800">No therapists on the roster for this date. Use <strong>+ Add Therapist</strong>.</div>';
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

    box.innerHTML = warn + '<table class="border-collapse w-full min-w-max">' +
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
const aTher2Refresh = () => { clearTimeout(aTher2Timer); aTher2Timer = setTimeout(aFillTherapists2, 350); };

async function aFillTherapists2() {
    const inp  = document.getElementById('aTher2');
    const list = document.getElementById('aTher2List');
    if (!inp || !list) return;
    const locId = aLocId();
    const date  = document.getElementById('aDate').value;
    const start = textToMins(document.getElementById('aTime').value);
    const dur   = Number((document.getElementById('aSrv').value || '').split('|')[1]) || 60;
    const th1   = document.getElementById('aTher').value;

    if (!locId || !date || start === null) { TH.cands2 = []; list.innerHTML = ''; aTher2Typed(); return; }
    const cands = await thCandidates(locId, date, start, dur);
    /* only therapists who have ARRIVED and are free for this slot; never the primary therapist */
    TH.cands2 = cands.filter(c => c.id !== th1 && c.ok);
    list.innerHTML = TH.cands2.map(c => `<option value="${esc(c.name)}"></option>`).join('');
    aTher2Typed();
}
/** Resolve what is typed in the New Booking "2nd therapist" box. {empty} | {id,name} | {err} */
const aResolveTher2 = () => resolveTherapistByName(document.getElementById('aTher2').value, TH.cands2);
/** Live feedback under the box while typing / after the list refreshes. */
function aTher2Typed() {
    const note = document.getElementById('aTher2Note'); if (!note) return;
    const r = aResolveTher2(), n = (TH.cands2 || []).length;
    if (r.empty) { note.innerText = n ? n + ' arrived therapist(s) available as 2nd — type a name, or leave blank for none.' : 'No other arrived therapist is free for this slot.'; note.className = 'text-[11px] text-sand-800 mt-1'; }
    else if (r.err) { note.innerText = r.err; note.className = 'text-[11px] text-rose-700 mt-1'; }
    else { note.innerText = 'Will assign ' + r.name + ' as 2nd therapist.'; note.className = 'text-[11px] text-emerald-700 mt-1'; }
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

/* ---- assign, change or REMOVE the 2nd therapist on an existing booking (inline panel: type a name; empty = remove) ---- */
async function dvAssign2(id) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const panelTd = document.querySelector('#bk-panels-' + id + ' td'); if (!panelTd) return;
    const open = panelTd.querySelector('.th2-panel');
    if (open) { open.remove(); return; }
    const cands = await thCandidates(b.loc_id, b.date, b.start_min, b.duration);
    /* arrived + free therapists, never the primary; keep the current 2nd even though its own booking makes it "busy" */
    TH.pick2[id] = cands.filter(c => c.id !== b.therapist_id && (c.ok || c.id === b.therapist_id_2));
    const cur = b.therapist_id_2 ? therapistNameById(b.therapist_id_2) : '';
    panelTd.innerHTML = `<div class="th2-panel p-2.5 bg-purple-50 border border-purple-200 rounded-lg space-y-1.5" data-id="${id}">
        <div class="text-[11px] text-sand-800 font-semibold">2nd therapist — ${esc(b.name)} <span class="font-normal">(type a name; empty = no 2nd therapist)</span></div>
        <div class="flex flex-wrap items-center gap-2 text-xs">
            <input id="th2-in-${id}" type="text" list="th2-dl-${id}" value="${esc(cur)}" autocomplete="off" placeholder="Type name, e.g. Priya"
                   onkeydown="if(event.key==='Enter'){event.preventDefault();dvAssign2Save('${id}')}" class="p-2 border border-sand-200 rounded-lg w-48">
            <datalist id="th2-dl-${id}">${TH.pick2[id].map(c => `<option value="${esc(c.name)}"></option>`).join('')}</datalist>
            <button onclick="dvAssign2Save('${id}')" class="px-3 py-1.5 bg-purple-700 text-white rounded-lg font-bold">Save</button>
            <button onclick="dvAssign2Clear('${id}')" class="px-3 py-1.5 bg-white border border-purple-300 text-purple-800 rounded-lg font-semibold">Clear (remove)</button>
            <button onclick="this.closest('.th2-panel').remove()" class="px-2 py-1.5 underline text-sand-800">Cancel</button>
        </div></div>`;
    const inp = document.getElementById('th2-in-' + id); if (inp && inp.focus) inp.focus();
}
async function dvAssign2Save(id) {
    const b = DV.rows.find(r => r.id === id); if (!b) return;
    const inp = document.getElementById('th2-in-' + id);
    const r = resolveTherapistByName(inp ? inp.value : '', TH.pick2[id] || []);
    if (r.err) { alert(r.err); return; }
    const tid = r.empty ? null : r.id;
    if (tid === (b.therapist_id_2 || null)) { const p = document.querySelector('#bk-panels-' + id + ' td'); if (p) p.innerHTML = ''; return; }
    const { data, error } = await sb.rpc('assign_therapist', { p_booking_id: id, p_therapist_id: tid, p_slot: 'secondary' });
    if (error) { alert('Could not assign: ' + error.message); return; }
    if (data !== 'ok') { alert('Not assigned — ' + thReason(data) + '.'); return; }
    /* dvLoad reloads bookings, then thLoad() (roster availability tracker), then re-renders KPI, Room View and the table */
    await dvLoad();
}
function dvAssign2Clear(id) {
    const inp = document.getElementById('th2-in-' + id); if (inp) inp.value = '';
    return dvAssign2Save(id);
}
